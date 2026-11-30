/**
 * Microphone capture with a simple energy-based voice activity detector.
 * It powers the live waveform, the "too noisy" banner and auto-stop on silence.
 */

export class MicError extends Error {
  constructor(
    message: string,
    public reason: "denied" | "unsupported" | "nodevice" | "other",
  ) {
    super(message);
  }
}

export const micSupported = () => !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

export async function openMic(): Promise<MediaStream> {
  if (!micSupported()) throw new MicError("This browser cannot record audio.", "unsupported");
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (e) {
    const name = (e as DOMException).name;
    if (name === "NotAllowedError" || name === "SecurityError") throw new MicError("Microphone permission was denied.", "denied");
    if (name === "NotFoundError") throw new MicError("No microphone found.", "nodevice");
    throw new MicError((e as Error).message, "other");
  }
}

const pickMime = () =>
  ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? "";

export interface RecordOptions {
  /** Stop after this much quiet once speech has started. */
  silenceMs: number;
  /** Give up if nobody speaks for this long. */
  noSpeechMs: number;
  maxMs: number;
  onLevel?: (level: number) => void;
  onNoisy?: (noisy: boolean) => void;
  onSpeechStart?: () => void;
}

export interface Recording {
  blob: Blob | null;
  spoke: boolean;
  durationMs: number;
}

/** Records until silence, max length, or `stop()` is called. */
export function recordUtterance(stream: MediaStream, opts: RecordOptions) {
  let stopRequested = false;
  let cancelled = false;
  let resolveStop: () => void = () => {};
  const stopped = new Promise<void>((r) => (resolveStop = r));

  const promise = (async (): Promise<Recording> => {
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);

    const mime = pickMime();
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((r) => (recorder.onstop = () => r()));
    recorder.start(250);

    const started = performance.now();
    // Rolling 3 s window of loudness; its quiet end (20th percentile) is the background noise.
    const recent: number[] = [];
    let floor = 0.01;
    // The speech threshold uses the quietest background seen so far, so it never climbs to speech level.
    let vadFloor = Infinity;
    let noisyFor = 0;
    let spoke = false;
    let loudFor = 0;
    let quietFor = 0;
    let noisy = false;
    let last = started;

    await new Promise<void>((resolve) => {
      const tick = () => {
        if (stopRequested || cancelled) return resolve();
        const now = performance.now();
        const dt = now - last;
        last = now;
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        opts.onLevel?.(Math.min(1, rms * 6));

        const elapsed = now - started;
        recent.push(rms);
        if (recent.length > 60) recent.shift();
        if (recent.length >= 10) {
          const sorted = [...recent].sort((a, b) => a - b);
          floor = Math.max(0.004, sorted[Math.floor(sorted.length * 0.2)]);
          vadFloor = Math.min(vadFloor, floor);
        }
        // Only call it noisy when even the pauses between words stay loud for 1.5 s.
        if (recent.length >= 40) {
          noisyFor = floor > 0.05 ? noisyFor + dt : Math.max(0, noisyFor - dt);
          const isNoisy = noisy ? noisyFor > 500 : noisyFor > 1500;
          if (isNoisy !== noisy) opts.onNoisy?.((noisy = isNoisy));
        }
        const threshold = Math.max(0.018, (Number.isFinite(vadFloor) ? vadFloor : 0.01) * 2.6);
        if (rms > threshold) {
          loudFor += dt;
          quietFor = 0;
          if (!spoke && loudFor > 180) {
            spoke = true;
            opts.onSpeechStart?.();
          }
        } else {
          loudFor = Math.max(0, loudFor - dt);
          quietFor += dt;
        }
        if (spoke && quietFor > opts.silenceMs) return resolve();
        if (!spoke && elapsed > opts.noSpeechMs) return resolve();
        if (elapsed > opts.maxMs) return resolve();
        setTimeout(tick, 50);
      };
      tick();
      stopped.then(resolve);
    });

    if (recorder.state !== "inactive") recorder.stop();
    await done;
    src.disconnect();
    ctx.close().catch(() => {});
    opts.onLevel?.(0);
    const durationMs = performance.now() - started;
    if (cancelled) return { blob: null, spoke: false, durationMs };
    // A manual stop counts as speech: the user decided they were done talking.
    const didSpeak = spoke || (stopRequested && durationMs > 1200);
    return { blob: didSpeak ? new Blob(chunks, { type: recorder.mimeType || "audio/webm" }) : null, spoke: didSpeak, durationMs };
  })();

  return {
    promise,
    stop: () => {
      stopRequested = true;
      resolveStop();
    },
    cancel: () => {
      cancelled = true;
      resolveStop();
    },
  };
}

export const extFor = (blob: Blob) => (blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm");
