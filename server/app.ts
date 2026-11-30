import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { parseNote, weekdayOf } from "../shared/parser.js";
import type { AppConfig, ExtractResult, LeadCard } from "../shared/types.js";
import { extractGemini, extractGroq, keys, ProviderError, speakElevenLabs, transcribeElevenLabs, transcribeGroq, type Transcript } from "./providers.js";

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const todayIST = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

/**
 * Combines the LLM card with the rule card. The LLM writes cleaner names and phrases;
 * the rules are deterministic about dates and digits, so they win where both answered
 * differently, and anything the LLM claims that is not in the transcript is dropped.
 */
/** "partner" -> "Partner decides", so the card always reads as a sentence. */
const decides = (v: string | null) => {
  if (!v) return null;
  const t = v.trim();
  return /decid|फैसला|ठरव/i.test(t) ? t : `${t[0].toUpperCase()}${t.slice(1)} decides`;
};

export function mergeCards(rules: LeadCard, llm: LeadCard, transcript: string): LeadCard {
  const spokenDigits = transcript.replace(/[०-९]/g, (d) => String("०१२३४५६७८९".indexOf(d))).replace(/\D/g, "");
  const phone = llm.phone && spokenDigits.includes(llm.phone) ? llm.phone : rules.phone;
  return {
    shop: llm.shop ?? rules.shop,
    contact: llm.contact ?? rules.contact,
    role: llm.role ?? rules.role,
    decisionMaker: rules.decisionMaker ?? decides(llm.decisionMaker),
    status: llm.status ?? rules.status,
    objections: llm.objections.length ? llm.objections : rules.objections,
    askedFor: llm.askedFor.length ? llm.askedFor : rules.askedFor,
    promises: llm.promises.length ? llm.promises : rules.promises,
    followUp: {
      date: rules.followUp.date ?? llm.followUp.date,
      time: rules.followUp.time ?? llm.followUp.time,
      qualifier: rules.followUp.time ? rules.followUp.qualifier : llm.followUp.qualifier,
      phrase: rules.followUp.phrase,
    },
    phone,
    salesRead: llm.salesRead ?? rules.salesRead,
  };
}

export const app = new Hono().basePath("/api");

app.onError((err, c) => {
  const status = err instanceof ProviderError ? err.status : 500;
  console.error(`[api] ${c.req.method} ${c.req.path}:`, err.message);
  return c.json({ error: err.message }, status as 500);
});

app.get("/health", (c) => c.json({ ok: true }));

app.get("/config", (c) => {
  const cfg: AppConfig = {
    stt: { provider: keys.elevenlabs ? "elevenlabs" : keys.groq ? "groq" : null, keySet: !!(keys.elevenlabs || keys.groq) },
    llm: {
      provider: keys.groq ? "groq" : keys.gemini ? "gemini" : null,
      keySet: !!(keys.groq || keys.gemini),
      model: keys.groq ? keys.groqModel : keys.gemini ? keys.geminiModel : null,
    },
    tts: { provider: keys.elevenlabs ? "elevenlabs" : null, keySet: !!keys.elevenlabs },
  };
  return c.json(cfg);
});

app.post("/transcribe", bodyLimit({ maxSize: 12 * 1024 * 1024 }), async (c) => {
  if (!keys.elevenlabs && !keys.groq) return c.json({ error: "key not set", provider: null }, 503);
  const form = await c.req.formData();
  const file = form.get("audio");
  if (!(file instanceof Blob) || file.size < 800) return c.json({ error: "No audio received. Hold the mic a little longer." }, 400);
  const lang = String(form.get("lang") ?? "");
  const started = Date.now();
  const name = (file as File).name || "note.webm";
  // ElevenLabs first (best with Hinglish), then Whisper on Groq; the browser keeps its own backup transcript.
  const attempts: Array<[string | undefined, () => Promise<Transcript>]> = [
    [keys.elevenlabs, () => transcribeElevenLabs(file, name, lang)],
    [keys.groq, () => transcribeGroq(file, name, lang)],
  ];
  const errors: string[] = [];
  for (const [key, run] of attempts) {
    if (!key) continue;
    try {
      const out = await run();
      return c.json({ ...out, ms: Date.now() - started, fallbackFrom: errors.length ? errors : undefined });
    } catch (e) {
      errors.push((e as Error).message);
      console.warn(`[transcribe] ${(e as Error).message}`);
    }
  }
  return c.json({ error: `Transcription failed: ${errors.join("; ")}` }, 502);
});

app.post("/extract", async (c) => {
  const { transcript, today: clientToday } = await c.req.json<{ transcript?: string; today?: string }>();
  const text = (transcript ?? "").trim();
  if (!text) return c.json({ error: "Empty note" }, 400);
  const today = clientToday && /^\d{4}-\d{2}-\d{2}$/.test(clientToday) ? clientToday : todayIST();
  const rules = parseNote(text, today);
  const result: ExtractResult = { card: rules.card, source: "rules", vagueFollowUp: rules.vague };
  // Total budget keeps the voice loop snappy: Groq usually answers in ~1 s, Gemini is the slower backup.
  const deadline = Date.now() + Number(process.env.LLM_BUDGET_MS ?? 8000);
  const weekday = WEEKDAY_NAMES[weekdayOf(today)];
  const chain: Array<[ExtractResult["source"], string | undefined, (ms: number) => Promise<LeadCard>]> = [
    ["groq", keys.groq, (ms) => extractGroq(text, today, weekday, ms)],
    ["gemini", keys.gemini, (ms) => extractGemini(text, today, weekday, ms)],
  ];
  const reasons: string[] = [];
  for (const [name, key, run] of chain) {
    const remaining = deadline - Date.now();
    if (!key || remaining < 800) continue;
    const started = Date.now();
    try {
      const llm = await run(name === "groq" ? Math.min(remaining, 5000) : remaining);
      result.card = mergeCards(rules.card, llm, text);
      result.source = name;
      console.log(`[extract] ${name} ok in ${Date.now() - started} ms`);
      break;
    } catch (e) {
      reasons.push((e as Error).message);
      console.warn(`[extract] ${name} failed after ${Date.now() - started} ms: ${(e as Error).message}`);
    }
  }
  if (result.source === "rules" && reasons.length) result.fallbackReason = reasons.join("; ");
  if (result.card.followUp.date) result.vagueFollowUp = false;
  return c.json(result);
});

app.post("/speak", async (c) => {
  if (!keys.elevenlabs) return c.json({ error: "key not set" }, 503);
  const { text, lang } = await c.req.json<{ text?: string; lang?: string }>();
  if (!text || text.length > 600) return c.json({ error: "Text missing or too long" }, 400);
  const audio = await speakElevenLabs(text, lang ?? "hi-IN");
  return c.body(audio, 200, { "content-type": "audio/mpeg", "cache-control": "no-store" });
});
