/**
 * The browser's own speech recognition (key-free fallback) and speech synthesis.
 */

type SR = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string; confidence: number } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
};

const SRClass = (): (new () => SR) | null =>
  ((window as unknown as { SpeechRecognition?: new () => SR }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => SR }).webkitSpeechRecognition) ??
  null;

export const deviceRecognitionSupported = () => !!SRClass();
export const isAndroid = () => /Android/i.test(navigator.userAgent);

export class RecognitionError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
  }
}

export interface DeviceListen {
  promise: Promise<string>;
  stop: () => void;
  cancel: () => void;
}

/**
 * Listens with the browser recogniser. `continuous` keeps going across pauses
 * (for the visit note); otherwise it ends after one utterance.
 */
export function listenDevice(opts: {
  lang: string;
  continuous: boolean;
  noSpeechMs: number;
  maxMs: number;
  silenceMs?: number;
  onInterim?: (text: string) => void;
  onSpeechStart?: () => void;
}): DeviceListen {
  const Ctor = SRClass();
  let rec: SR | null = null;
  let cancelled = false;
  const finals: string[] = [];
  let interim = "";
  let stopFn = () => {};

  const promise = new Promise<string>((resolve, reject) => {
    if (!Ctor) return reject(new RecognitionError("Speech recognition is not available in this browser.", "unsupported"));
    rec = new Ctor();
    rec.lang = opts.lang;
    rec.continuous = opts.continuous;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let heard = false;
    let lastActivity = Date.now();
    const started = Date.now();
    let restarts = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      const text = [...finals, interim].join(" ").replace(/\s+/g, " ").trim();
      resolve(cancelled ? "" : text);
    };
    const watch = setInterval(() => {
      const now = Date.now();
      if (!heard && now - started > opts.noSpeechMs) rec?.stop();
      if (heard && opts.silenceMs && now - lastActivity > opts.silenceMs) rec?.stop();
      if (now - started > opts.maxMs) rec?.stop();
    }, 200);

    rec.onspeechstart = () => opts.onSpeechStart?.();
    rec.onresult = (e) => {
      heard = true;
      lastActivity = Date.now();
      interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finals.push(r[0].transcript.trim());
        else interim += r[0].transcript;
      }
      opts.onInterim?.([...finals, interim].join(" ").trim());
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      settled = true;
      clearInterval(watch);
      const msg =
        e.error === "not-allowed" || e.error === "service-not-allowed"
          ? "Microphone permission was denied."
          : e.error === "network"
            ? "Browser speech recognition needs an internet connection."
            : e.error === "language-not-supported"
              ? "This browser cannot recognise the chosen language."
              : `Speech recognition error: ${e.error}`;
      reject(new RecognitionError(msg, e.error));
    };
    rec.onend = () => {
      // Chrome ends continuous sessions on its own after a pause; restart while the user is still talking.
      const now = Date.now();
      const keepGoing =
        opts.continuous && !cancelled && !stopped && restarts < 8 && now - started < opts.maxMs && (!opts.silenceMs || now - lastActivity < opts.silenceMs);
      if (keepGoing && !settled) {
        restarts++;
        try {
          rec?.start();
          return;
        } catch {
          /* fall through */
        }
      }
      finish();
    };
    let stopped = false;
    stopFn = () => {
      stopped = true;
      rec?.stop();
    };
    try {
      rec.start();
    } catch (e) {
      reject(new RecognitionError((e as Error).message, "start-failed"));
    }
  });

  return {
    promise,
    stop: () => stopFn(),
    cancel: () => {
      cancelled = true;
      try {
        rec?.abort();
      } catch {
        /* ignore */
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Speech synthesis
// ---------------------------------------------------------------------------

let voicesReady: Promise<SpeechSynthesisVoice[]> | null = null;
function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!("speechSynthesis" in window)) return Promise.resolve([]);
  voicesReady ??= new Promise((resolve) => {
    const now = speechSynthesis.getVoices();
    if (now.length) return resolve(now);
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
  return voicesReady;
}

export async function pickVoice(lang: string): Promise<SpeechSynthesisVoice | null> {
  const voices = await loadVoices();
  const base = lang.split("-")[0];
  const score = (v: SpeechSynthesisVoice) =>
    (v.lang.replace("_", "-") === lang ? 4 : v.lang.startsWith(base) ? 2 : 0) + (/google|natural|neural|premium|enhanced/i.test(v.name) ? 1 : 0);
  const ranked = voices.filter((v) => score(v) >= 2).sort((a, b) => score(b) - score(a));
  if (ranked[0]) return ranked[0];
  // Marathi voices are rare on desktop: Hindi reads Devanagari Marathi acceptably.
  if (base === "mr") return pickVoice("hi-IN");
  if (base === "hi") return voices.find((v) => v.lang.replace("_", "-") === "en-IN") ?? null;
  return null;
}

let currentAudio: HTMLAudioElement | null = null;
let finishCurrent: (() => void) | null = null;

/** Stops any speech and lets whoever was waiting on it carry on. */
export function stopSpeaking() {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  finishCurrent?.();
  finishCurrent = null;
}

/** Speaks with the device voice. Resolves when finished (or after a safety timeout). */
export async function speakDevice(text: string, lang: string, rate = 1.02): Promise<void> {
  if (!("speechSynthesis" in window) || !text) return;
  const voice = await pickVoice(lang);
  speechSynthesis.cancel();
  // Chrome stops long utterances after ~15 s, so speak sentence by sentence.
  const parts = text.match(/[^.?!।]+[.?!।]?/g)?.map((s) => s.trim()).filter(Boolean) ?? [text];
  for (const part of parts) {
    await new Promise<void>((resolve) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = voice?.lang ?? lang;
      if (voice) u.voice = voice;
      u.rate = rate;
      const safety = setTimeout(resolve, 2500 + part.length * 120);
      u.onend = u.onerror = () => {
        clearTimeout(safety);
        resolve();
      };
      speechSynthesis.speak(u);
    });
  }
}

/** Plays server-generated speech; throws so the caller can fall back to the device voice. */
export async function playAudio(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  currentAudio = audio;
  try {
    await new Promise<void>((resolve, reject) => {
      finishCurrent = resolve;
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error("audio playback failed"));
      audio.play().catch(reject);
    });
  } finally {
    finishCurrent = null;
    URL.revokeObjectURL(url);
    if (currentAudio === audio) currentAudio = null;
  }
}
