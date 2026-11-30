/**
 * One listen() and one speak() for the whole app, whatever is available:
 *   cloud:  mic -> /api/transcribe (ElevenLabs, then Groq Whisper), with the browser
 *           recogniser running alongside on desktop as live captions and a backup transcript
 *   device: the browser recogniser only (no keys needed)
 *   typed:  handled by the UI when neither works
 */
import type { AppConfig, ExtractResult } from "../../shared/types";
import { parseNote } from "../../shared/parser";
import { extFor, MicError, openMic, recordUtterance } from "./audio";
import { deviceRecognitionSupported, isAndroid, listenDevice, playAudio, RecognitionError, speakDevice, stopSpeaking } from "./speech";
import { recogLang, spoken, voiceLang, type Line } from "./lines";
import type { LangMode, Settings } from "./store";

export type Engine = "cloud" | "device" | "none";

export function pickEngine(cfg: AppConfig | null, settings: Settings): Engine {
  const cloudOk = !!cfg?.stt.keySet && typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  if (settings.engine === "auto" && cloudOk) return "cloud";
  if (deviceRecognitionSupported()) return "device";
  return cloudOk ? "cloud" : "none";
}

export interface ListenHooks {
  onLevel?: (v: number) => void;
  onInterim?: (text: string) => void;
  onNoisy?: (noisy: boolean) => void;
  onPhase?: (phase: "listening" | "transcribing") => void;
}

export interface ListenResult {
  text: string;
  engine: Engine;
  /** Kept so a failed upload can be retried or queued offline. */
  audio?: Blob;
  note?: string;
}

export class TranscribeError extends Error {
  constructor(
    message: string,
    public audio?: Blob,
    public offline = false,
  ) {
    super(message);
  }
}

export interface ListenHandle {
  promise: Promise<ListenResult>;
  /** Finish now and use what was said so far. */
  stop: () => void;
  /** Abandon without a result. */
  cancel: () => void;
}

export async function transcribeBlob(audio: Blob, mode: LangMode): Promise<{ text: string; provider: string }> {
  if (!navigator.onLine) throw new TranscribeError("You're offline. The note is saved and will be processed when you're back online.", audio, true);
  const form = new FormData();
  form.append("audio", audio, `note.${extFor(audio)}`);
  form.append("lang", mode === "mr" ? "mr" : mode === "en" ? "en" : "");
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 45_000);
      const res = await fetch("/api/transcribe", { method: "POST", body: form, signal: ctrl.signal });
      clearTimeout(t);
      const data = await res.json().catch(() => ({}));
      if (res.ok) return { text: String(data.text ?? ""), provider: String(data.provider ?? "cloud") };
      lastErr = data.error ?? `HTTP ${res.status}`;
      if (res.status === 400 || res.status === 503) break;
    } catch (e) {
      lastErr = (e as Error).name === "AbortError" ? "Transcription timed out" : (e as Error).message;
      if (!navigator.onLine) throw new TranscribeError("You're offline. The note is saved and will be processed when you're back online.", audio, true);
    }
  }
  throw new TranscribeError(lastErr || "Transcription failed", audio);
}

export function listen(
  engine: Engine,
  mode: LangMode,
  kind: "note" | "short",
  hooks: ListenHooks = {},
): ListenHandle {
  const note = kind === "note";
  const timing = note
    ? { silenceMs: 3500, noSpeechMs: 9000, maxMs: 75_000 }
    : { silenceMs: 1300, noSpeechMs: 8000, maxMs: 15_000 };

  if (engine === "device") {
    const h = listenDevice({
      lang: recogLang(mode),
      continuous: note,
      noSpeechMs: timing.noSpeechMs,
      maxMs: timing.maxMs,
      silenceMs: note ? timing.silenceMs : undefined,
      onInterim: hooks.onInterim,
      onSpeechStart: () => hooks.onLevel?.(0.6),
    });
    hooks.onPhase?.("listening");
    // The device recogniser has no level meter; give the waveform a gentle pulse instead.
    let pulse = 0;
    const iv = setInterval(() => hooks.onLevel?.(0.25 + 0.2 * Math.abs(Math.sin((pulse += 0.5)))), 120);
    const promise = h.promise.then(
      (text) => ({ text, engine }),
      (e) => {
        throw e;
      },
    );
    promise.finally(() => {
      clearInterval(iv);
      hooks.onLevel?.(0);
    });
    return { promise, stop: h.stop, cancel: h.cancel };
  }

  // Cloud engine.
  let stopRec = () => {};
  let cancelRec = () => {};
  let backup: ReturnType<typeof listenDevice> | null = null;
  let cancelled = false;

  const promise = (async (): Promise<ListenResult> => {
    const stream = await openMic();
    try {
      // On Android the browser recogniser fights MediaRecorder for the mic, so captions are desktop-only.
      if (deviceRecognitionSupported() && !isAndroid()) {
        backup = listenDevice({
          lang: recogLang(mode),
          continuous: true,
          noSpeechMs: timing.maxMs,
          maxMs: timing.maxMs,
          onInterim: hooks.onInterim,
        });
        backup.promise.catch(() => "");
      }
      hooks.onPhase?.("listening");
      const rec = recordUtterance(stream, { ...timing, onLevel: hooks.onLevel, onNoisy: hooks.onNoisy });
      stopRec = rec.stop;
      cancelRec = rec.cancel;
      const r = await rec.promise;
      backup?.stop();
      const backupText = backup ? await Promise.race([backup.promise.catch(() => ""), new Promise<string>((res) => setTimeout(() => res(""), 1200))]) : "";
      if (cancelled) return { text: "", engine };
      if (!r.blob) return { text: "", engine };
      hooks.onPhase?.("transcribing");
      try {
        const t = await transcribeBlob(r.blob, mode);
        return { text: t.text || backupText, engine, audio: r.blob };
      } catch (e) {
        if (backupText && !(e instanceof TranscribeError && e.offline)) {
          return { text: backupText, engine: "device", audio: r.blob, note: "Cloud transcription failed, used the browser's transcript." };
        }
        throw e;
      }
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  })();

  return {
    promise,
    stop: () => stopRec(),
    cancel: () => {
      cancelled = true;
      cancelRec();
      backup?.cancel();
    },
  };
}

export const describeListenError = (e: unknown): { message: string; micBlocked: boolean } => {
  if (e instanceof MicError) {
    if (e.reason === "denied") return { message: "Microphone is blocked. Allow it from the lock icon in the address bar, or type the note instead.", micBlocked: true };
    if (e.reason === "unsupported") return { message: "This browser can't record audio. Use Chrome, or type the note.", micBlocked: true };
    if (e.reason === "nodevice") return { message: "No microphone found. Plug one in, or type the note.", micBlocked: true };
  }
  if (e instanceof RecognitionError) {
    return { message: e.message, micBlocked: e.code === "not-allowed" || e.code === "service-not-allowed" || e.code === "unsupported" };
  }
  return { message: (e as Error)?.message ?? "Something went wrong while listening.", micBlocked: false };
};

// ---------------------------------------------------------------------------
// Speaking
// ---------------------------------------------------------------------------

/** Cloud voice is switched off for the session once the key or its quota fails, so replies never stall. */
let cloudVoiceDown = false;
const voiceCache = new Map<string, Blob>();

async function fetchVoice(text: string, mode: LangMode): Promise<Blob | null> {
  const cacheKey = `${mode}|${text}`;
  const hit = voiceCache.get(cacheKey);
  if (hit) return hit;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetch("/api/speak", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, lang: voiceLang(mode) }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      if (res.status === 503 || res.status === 401 || res.status === 402 || res.status === 429) cloudVoiceDown = true;
      return null;
    }
    const blob = await res.blob();
    if (voiceCache.size > 60) voiceCache.delete(voiceCache.keys().next().value!);
    voiceCache.set(cacheKey, blob);
    return blob;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export async function speak(line: Line, mode: LangMode, cloudVoice: boolean): Promise<void> {
  stopSpeaking();
  const text = spoken(line, mode);
  if (!text.trim()) return;
  if (cloudVoice && !cloudVoiceDown) {
    const blob = await fetchVoice(text, mode);
    if (blob) {
      try {
        return await playAudio(blob);
      } catch {
        /* autoplay blocked or decode failed: use the device voice */
      }
    }
  }
  await speakDevice(text, voiceLang(mode));
}

/** Starts fetching a line's audio early so it plays the moment it is needed. */
export function prefetchVoice(line: Line, mode: LangMode, cloudVoice: boolean) {
  if (cloudVoice && !cloudVoiceDown) void fetchVoice(spoken(line, mode), mode);
}

// ---------------------------------------------------------------------------
// Extraction with an offline/server-down fallback to the same parser in the browser
// ---------------------------------------------------------------------------

export async function extract(transcript: string, today: string): Promise<ExtractResult> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12_000);
    const res = await fetch("/api/extract", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transcript, today }),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (res.ok) return (await res.json()) as ExtractResult;
  } catch {
    /* use the local parser */
  }
  const local = parseNote(transcript, today);
  return { card: local.card, source: "rules", vagueFollowUp: local.vague, fallbackReason: "Server unreachable, parsed on this device." };
}
