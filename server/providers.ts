/**
 * Thin clients for the optional cloud providers. Every call has a timeout and a
 * bounded retry, and every caller has a key-free fallback, so a slow or missing
 * provider never blocks the voice loop.
 */
import { emptyCard, type LeadCard, type Status } from "../shared/types.js";

const env = (k: string) => {
  const v = process.env[k]?.trim();
  return v && !v.startsWith("your-") ? v : undefined;
};

export const keys = {
  get elevenlabs() {
    return env("ELEVENLABS_API_KEY");
  },
  get groq() {
    return env("GROQ_API_KEY");
  },
  get groqModel() {
    return env("GROQ_MODEL") ?? "openai/gpt-oss-120b";
  },
  get gemini() {
    return env("GEMINI_API_KEY");
  },
  get geminiModel() {
    return env("GEMINI_MODEL") ?? "gemini-3.6-flash";
  },
  get ttsModel() {
    return env("ELEVENLABS_TTS_MODEL") ?? "eleven_multilingual_v2";
  },
  get voiceId() {
    return env("ELEVENLABS_VOICE_ID") ?? "iP95p4xoKVk53GoZ742B";
  },
  get geminiTimeoutMs() {
    return Number(env("GEMINI_TIMEOUT_MS") ?? 9000);
  },
};

export class ProviderError extends Error {
  constructor(
    message: string,
    public status: number,
    public retryable: boolean,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fn(ctrl.signal);
  } catch (e) {
    if (ctrl.signal.aborted) throw new ProviderError(`timed out after ${ms} ms`, 504, true);
    throw e instanceof ProviderError ? e : new ProviderError(String((e as Error).message ?? e), 502, true);
  } finally {
    clearTimeout(t);
  }
}

/** Retries retryable failures until attempts run out or the deadline passes. */
async function retrying<T>(attempts: number, deadline: number, fn: (remaining: number) => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    const remaining = deadline - Date.now();
    if (remaining < 400) break;
    try {
      return await fn(remaining);
    } catch (e) {
      last = e;
      if (e instanceof ProviderError && !e.retryable) throw e;
      await sleep(Math.min(250 * 2 ** i, 1000));
    }
  }
  throw last instanceof Error ? last : new ProviderError("provider unavailable", 503, true);
}

const retryableStatus = (s: number) => s === 404 || s === 408 || s === 409 || s === 425 || s === 429 || s >= 500;

// ---------------------------------------------------------------------------
// ElevenLabs Scribe: speech to text
// ---------------------------------------------------------------------------

export interface Transcript {
  text: string;
  languageCode: string | null;
  provider: "elevenlabs" | "groq";
}

export async function transcribeElevenLabs(audio: Blob, filename: string, languageHint?: string): Promise<Transcript> {
  const key = keys.elevenlabs;
  if (!key) throw new ProviderError("ELEVENLABS_API_KEY not set", 503, false);
  const deadline = Date.now() + 30_000;
  return retrying(3, deadline, (remaining) =>
    withTimeout(Math.min(remaining, 20_000), async (signal) => {
      const form = new FormData();
      form.append("model_id", "scribe_v2");
      form.append("file", audio, filename);
      form.append("tag_audio_events", "false");
      // Scribe auto-detects and handles Hindi-English code-switching on its own; a hint only helps
      // when the user has pinned Marathi, which is otherwise often heard as Hindi.
      if (languageHint === "mr") form.append("language_code", "mar");
      const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
        method: "POST",
        headers: { "xi-api-key": key },
        body: form,
        signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new ProviderError(`ElevenLabs STT ${res.status}: ${body.slice(0, 200)}`, res.status, retryableStatus(res.status) && res.status !== 404);
      }
      const data = (await res.json()) as { text?: string; language_code?: string };
      return { text: (data.text ?? "").trim(), languageCode: data.language_code ?? null, provider: "elevenlabs" as const };
    }),
  );
}

/** Second cloud option: Whisper large v3 on Groq. */
export async function transcribeGroq(audio: Blob, filename: string, languageHint?: string): Promise<Transcript> {
  const key = keys.groq;
  if (!key) throw new ProviderError("GROQ_API_KEY not set", 503, false);
  return retrying(2, Date.now() + 20_000, (remaining) =>
    withTimeout(Math.min(remaining, 15_000), async (signal) => {
      const form = new FormData();
      form.append("model", "whisper-large-v3");
      form.append("file", audio, filename);
      form.append("response_format", "json");
      form.append("temperature", "0");
      if (languageHint === "mr" || languageHint === "hi" || languageHint === "en") form.append("language", languageHint);
      form.append("prompt", "Hinglish sales visit note. Sharma Cafe, Rahul bhai, interested hai, Thursday 4 baje, demo, menu, partner.");
      const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: form,
        signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new ProviderError(`Groq STT ${res.status}: ${body.slice(0, 160)}`, res.status, retryableStatus(res.status) && res.status !== 404);
      }
      const data = (await res.json()) as { text?: string };
      return { text: (data.text ?? "").trim(), languageCode: null, provider: "groq" as const };
    }),
  );
}

// ---------------------------------------------------------------------------
// ElevenLabs text to speech (optional "cloud voice")
// ---------------------------------------------------------------------------

const ttsCache = new Map<string, ArrayBuffer>();

export async function speakElevenLabs(text: string, lang: string): Promise<ArrayBuffer> {
  const key = keys.elevenlabs;
  if (!key) throw new ProviderError("ELEVENLABS_API_KEY not set", 503, false);
  const cacheKey = `${lang}|${text}`;
  const hit = ttsCache.get(cacheKey);
  if (hit) return hit;
  const model = keys.ttsModel;
  const languageCode = lang.startsWith("en") ? "en" : "hi";
  const audio = await retrying(2, Date.now() + 12_000, (remaining) =>
    withTimeout(Math.min(remaining, 8000), async (signal) => {
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${keys.voiceId}?output_format=mp3_44100_64`, {
        method: "POST",
        headers: { "xi-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({
          text,
          model_id: model,
          // Only the v2.5 models accept a language code; multilingual v2 detects it from the text.
          ...(model.includes("v2_5") ? { language_code: languageCode } : {}),
          voice_settings: { stability: 0.5, similarity_boost: 0.8, style: 0.15, use_speaker_boost: true, speed: 1.0 },
        }),
        signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        // 401/402 mean the key or its free quota ran out: do not retry, let the browser voice take over.
        throw new ProviderError(`ElevenLabs TTS ${res.status}: ${body.slice(0, 160)}`, res.status, retryableStatus(res.status) && res.status !== 404);
      }
      return res.arrayBuffer();
    }),
  );
  if (ttsCache.size > 200) ttsCache.delete(ttsCache.keys().next().value!);
  ttsCache.set(cacheKey, audio);
  return audio;
}

// ---------------------------------------------------------------------------
// Gemini: transcript to lead card
// ---------------------------------------------------------------------------

const EXTRACT_PROMPT = (transcript: string, today: string, weekday: string) => `You turn a field salesperson's spoken visit note into a lead card.
The note is Hinglish, Hindi, Marathi or English, possibly in Devanagari. Today is ${weekday}, ${today} (Asia/Kolkata).

Rules:
- Never guess. If something was not said, use null (or [] for lists).
- Write every value in Roman script, short, in plain English or Hinglish (e.g. "Sharma Cafe", "Rahul bhai", "Menu in Marathi").
- status: "hot" (ready to buy), "warm" (interested or follow-up planned), "cold" (refused). null only if nothing hints at it.
- decisionMaker: who makes the buying decision, e.g. "Partner decides" when the note says they will ask the partner. null if not said; do not assume the contact decides.
- objections: reasons for hesitation, each under 6 words, in English (e.g. "Price feels high").
- askedFor: what the customer asked for (e.g. "Menu in Marathi"). promises: what the salesperson promised to do next (e.g. "Show a demo"); not what the customer will do.
- followUpDate: resolve weekday or relative words (kal = tomorrow, parso = day after) to YYYY-MM-DD. A bare weekday means its next occurrence after today.
- followUpTime: 24h HH:MM. Shop hours: "4 baje" without am/pm means 16:00. followUpQualifier: "after", "before" or "at".
- phone: digits only, exactly as spoken. salesRead: the salesperson's own impression, if stated.

Return only JSON with keys: shop, contact, role, decisionMaker, status, objections, askedFor, promises, followUpDate, followUpTime, followUpQualifier, phone, salesRead.

Note: """${transcript}"""`;

const str = (v: unknown) => (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim() : null);
const list = (v: unknown) => (Array.isArray(v) ? v.map(str).filter((x): x is string => !!x).slice(0, 5) : []);

function coerceCard(raw: Record<string, unknown>): LeadCard {
  const card = emptyCard();
  card.shop = str(raw.shop);
  card.contact = str(raw.contact);
  card.role = str(raw.role);
  card.decisionMaker = str(raw.decisionMaker);
  const st = str(raw.status)?.toLowerCase();
  card.status = st === "hot" || st === "warm" || st === "cold" ? (st as Status) : null;
  card.objections = list(raw.objections);
  card.askedFor = list(raw.askedFor);
  card.promises = list(raw.promises);
  const date = str(raw.followUpDate);
  const time = str(raw.followUpTime);
  const q = str(raw.followUpQualifier);
  card.followUp = {
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    time: time && /^\d{2}:\d{2}$/.test(time) ? time : null,
    qualifier: q === "after" || q === "before" || q === "at" ? q : null,
    phrase: null,
  };
  card.phone = str(raw.phone)?.replace(/\D/g, "") || null;
  card.salesRead = str(raw.salesRead);
  return card;
}

/** Groq (OpenAI-compatible) answers in about a second, so it is tried first. */
export async function extractGroq(transcript: string, today: string, weekday: string, budgetMs: number): Promise<LeadCard> {
  const key = keys.groq;
  if (!key) throw new ProviderError("GROQ_API_KEY not set", 503, false);
  const model = keys.groqModel;
  return retrying(2, Date.now() + budgetMs, (remaining) =>
    withTimeout(remaining, async (signal) => {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: "json_object" },
          ...(model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}),
          messages: [{ role: "user", content: EXTRACT_PROMPT(transcript, today, weekday) }],
        }),
        signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new ProviderError(`Groq ${res.status}: ${body.slice(0, 160)}`, res.status, retryableStatus(res.status) && res.status !== 404);
      }
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = data.choices?.[0]?.message?.content ?? "";
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      if (!json) throw new ProviderError("Groq returned no JSON", 502, true);
      return coerceCard(JSON.parse(json));
    }),
  );
}

export async function extractGemini(transcript: string, today: string, weekday: string, budgetMs = keys.geminiTimeoutMs): Promise<LeadCard> {
  const key = keys.gemini;
  if (!key) throw new ProviderError("GEMINI_API_KEY not set", 503, false);
  const model = keys.geminiModel;
  const thinking = model.startsWith("gemini-2.5") ? { thinkingBudget: 0 } : { thinkingLevel: "minimal" };
  // The free tier sometimes answers an instant empty 404 or stalls; retry fast failures inside one budget.
  return retrying(4, Date.now() + budgetMs, (remaining) =>
    withTimeout(remaining, async (signal) => {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: EXTRACT_PROMPT(transcript, today, weekday) }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0, thinkingConfig: thinking },
        }),
        signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new ProviderError(`Gemini ${res.status}: ${body.slice(0, 160) || "empty response"}`, res.status, retryableStatus(res.status));
      }
      const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      if (!json) throw new ProviderError("Gemini returned no JSON", 502, true);
      return coerceCard(JSON.parse(json));
    }),
  );
}
