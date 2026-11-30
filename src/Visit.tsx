import { useCallback, useEffect, useRef, useState } from "react";
import { addDays, parseReply, weekdayOf, type Reply } from "../shared/parser";
import type { AppConfig, ExtractSource, FieldKey, Lead, LeadCard, Status } from "../shared/types";
import { Icon, LeadCardView, Waveform } from "./components";
import { L, caption, changedLine, confirmPhone, localToday, readBack, savedLine, say, type Line } from "./lib/lines";
import { addPending, applyDictionary, learnWord, loadDictionary, upsertLead, type Settings } from "./lib/store";
import { describeListenError, extract, listen, pickEngine, speak, transcribeBlob, TranscribeError, type Engine, type ListenHandle } from "./lib/voice";
import { stopSpeaking } from "./lib/speech";

export const DEMO_TRANSCRIPT =
  "Sharma Cafe se abhi nikla. Rahul bhai owner hai. Interested hai lekin menu Marathi mein chahiye. Price thoda zyada laga, partner se pooch ke batayenge. Thursday 4 baje ke baad aana hai, demo dikhana hai. Number hai 98220 45617.";

type Phase = "listening" | "transcribing" | "understanding" | "speaking" | "waiting" | "demo" | "saved";
type Input = { via: "voice" | "tap" | "type" | "mic"; text: string; value?: string };
interface Choice {
  label: string;
  value: string;
}

const SOURCE_LABEL: Record<ExtractSource, string> = { groq: "AI (Groq)", gemini: "AI (Gemini)", rules: "Built-in parser" };
const ENGINE_LABEL: Record<Engine, string> = { cloud: "Cloud speech", device: "Phone speech", none: "Typing" };

interface Props {
  cfg: AppConfig | null;
  settings: Settings;
  demo: boolean;
  onSaved: (leads: Lead[]) => void;
  onClose: () => void;
  onRestart: (demo: boolean) => void;
}

export default function Visit({ cfg, settings, demo, onSaved, onClose, onRestart }: Props) {
  const mode = settings.lang;
  const [phase, setPhase] = useState<Phase>(demo ? "demo" : "listening");
  const [prompt, setPrompt] = useState<Line | null>(demo ? null : L.notePrompt);
  const [interim, setInterim] = useState("");
  const [transcript, setTranscript] = useState("");
  const [card, setCardState] = useState<LeadCard | null>(null);
  const [highlight, setHighlight] = useState<FieldKey[]>([]);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [level, setLevel] = useState(0);
  const [noisy, setNoisy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [source, setSource] = useState<ExtractSource | null>(null);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [engine, setEngine] = useState<Engine>(() => pickEngine(cfg, settings));
  const [noteKind, setNoteKind] = useState<"note" | "short">("note");
  const [steps, setSteps] = useState<{ heard: boolean; written: boolean; understood: boolean }>({ heard: false, written: false, understood: false });
  const [editing, setEditing] = useState<FieldKey | null>(null);

  const alive = useRef(true);
  const engineRef = useRef<Engine>(engine);
  const cardRef = useRef<LeadCard | null>(null);
  const handleRef = useRef<ListenHandle | null>(null);
  const inputRef = useRef<((i: Input) => void) | null>(null);
  const typedOnly = useRef(engine === "none");

  const setCard = (c: LeadCard) => {
    cardRef.current = c;
    setCardState({ ...c });
  };
  const switchEngine = (e: Engine) => {
    engineRef.current = e;
    setEngine(e);
  };

  const provide = useCallback((i: Input) => {
    const f = inputRef.current;
    inputRef.current = null;
    f?.(i);
  }, []);

  useEffect(() => {
    alive.current = true;
    const today = localToday();
    const abort = () => {
      if (!alive.current) throw new Error("closed");
    };

    const sayLine = async (line: Line) => {
      abort();
      setPrompt(line);
      setPhase("speaking");
      await speak(line, mode, !settings.phoneVoice);
      abort();
    };

    const waitInput = () => new Promise<Input>((res) => (inputRef.current = res));

    /** Listens once, but a tap or typed answer can win the race. */
    const hear = async (kind: "note" | "short"): Promise<Input> => {
      abort();
      setInterim("");
      setNoteKind(kind);
      const userInput = waitInput();
      if (typedOnly.current) {
        setPhase("waiting");
        setTyping(true);
        return userInput;
      }
      setPhase("listening");
      let h: ListenHandle;
      try {
        h = listen(engineRef.current, mode, kind, {
          onLevel: setLevel,
          onInterim: setInterim,
          onNoisy: setNoisy,
          onPhase: (p) => alive.current && setPhase(p === "transcribing" ? "transcribing" : "listening"),
        });
      } catch (e) {
        return handleListenError(e, kind, userInput);
      }
      handleRef.current = h;
      try {
        const r = await Promise.race([h.promise.then((x) => ({ via: "voice" as const, text: x.text, note: x.note })), userInput]);
        if (r.via !== "voice") {
          h.cancel();
          return r;
        }
        inputRef.current = null;
        if ("note" in r && r.note) setNotice(r.note);
        return r;
      } catch (e) {
        return handleListenError(e, kind, userInput);
      } finally {
        handleRef.current = null;
        setLevel(0);
      }
    };

    const handleListenError = async (e: unknown, kind: "note" | "short", userInput: Promise<Input>): Promise<Input> => {
      abort();
      if (e instanceof TranscribeError && e.offline && e.audio && kind === "note") {
        await addPending(e.audio);
        setError(e.message);
        setPhase("waiting");
        return { via: "tap", text: "", value: "__offline" };
      }
      const { message, micBlocked } = describeListenError(e);
      if (micBlocked) {
        typedOnly.current = true;
        setError(`${message} You can still type, or tap the buttons.`);
        setTyping(true);
        setPhase("waiting");
        return userInput;
      }
      // Cloud speech is down even after retries and Groq: switch to the phone's recogniser for the rest of the visit.
      if (engineRef.current === "cloud" && pickEngine(null, { ...settings, engine: "device" }) === "device") {
        switchEngine("device");
        setError("Cloud speech isn't responding, so I switched to your phone's speech recognition. Please say it once more.");
      } else {
        setError(message);
      }
      inputRef.current = null;
      return hear(kind);
    };

    /** Asks a question by voice; repeats once on silence, then waits with the mic visible. */
    const askFor = async (line: Line, opts: Choice[] = []): Promise<Input> => {
      let speakIt = true;
      let silent = 0;
      for (;;) {
        abort();
        setChoices(opts);
        if (speakIt) await sayLine(line);
        const inp = await hear("short");
        if (inp.via !== "voice" || inp.text.trim()) {
          setChoices([]);
          setError(null);
          return inp;
        }
        silent++;
        if (silent === 1) {
          speakIt = true;
          continue;
        }
        setPrompt(L.tapToSpeak);
        setPhase("waiting");
        const t = await waitInput();
        if (t.via === "mic") {
          speakIt = false;
          continue;
        }
        setChoices([]);
        return t;
      }
    };

    const applyPatch = async (patch: Partial<LeadCard>, fields: FieldKey[]) => {
      const before = cardRef.current!;
      // Names the user corrected go into the personal dictionary for later visits.
      if (patch.shop) await learnWord(before.shop, patch.shop);
      if (patch.contact) await learnWord(before.contact, patch.contact);
      setCard({ ...before, ...patch });
      setHighlight(fields);
    };

    const yesNo: Choice[] = [
      { label: "Haan, sahi hai", value: "yes" },
      { label: "Nahi", value: "no" },
    ];
    const asReply = (inp: Input, expecting?: FieldKey): Reply =>
      inp.via === "tap"
        ? inp.value === "yes"
          ? { kind: "yes" }
          : inp.value === "skip"
            ? { kind: "skip" }
            : { kind: "no" }
        : parseReply(inp.text, cardRef.current!, today, expecting);

    // ----------------------------------------------------------------------------------

    const getNote = async (): Promise<string | null> => {
      if (demo) return playDemo();
      let silent = 0;
      for (;;) {
        setPrompt(L.notePrompt);
        const inp = await hear("note");
        if (inp.value === "__offline") return null;
        if (inp.text.trim()) return inp.text.trim();
        if (inp.via === "mic") continue;
        silent++;
        if (silent === 1) {
          await sayLine(L.noSpeech);
          continue;
        }
        setPrompt(L.tapToSpeak);
        setPhase("waiting");
        const t = await waitInput();
        if (t.text.trim()) return t.text.trim();
      }
    };

    const playDemo = async (): Promise<string> => {
      setPrompt(say("Demo: ek recorded Hinglish visit note chal raha hai.", "डेमो: एक रिकॉर्डेड विज़िट नोट चल रहा है।", "Demo: playing a recorded Hinglish visit note.", "डेमो: एक रेकॉर्ड केलेली नोंद चालू आहे."));
      setPhase("demo");
      const res = await fetch("/demo/sharma-cafe.mp3");
      const blob = await res.blob();
      const audio = new Audio(URL.createObjectURL(blob));
      const words = DEMO_TRANSCRIPT.split(" ");
      // With a speech key the demo clip goes through the real transcription path.
      const cloud = cfg?.stt.keySet ? transcribeBlob(blob, mode).catch(() => null) : Promise.resolve(null);
      await new Promise<void>((resolve) => {
        audio.onloadedmetadata = () => {
          const per = (audio.duration * 1000) / words.length;
          words.forEach((_, i) => setTimeout(() => alive.current && setInterim(words.slice(0, i + 1).join(" ")), per * (i + 0.5)));
        };
        audio.onended = () => resolve();
        audio.onerror = () => resolve();
        audio.play().catch(() => resolve());
        setLevel(0.5);
        const iv = setInterval(() => (alive.current ? setLevel(0.3 + Math.random() * 0.6) : clearInterval(iv)), 90);
        audio.addEventListener("ended", () => clearInterval(iv));
      });
      setLevel(0);
      abort();
      setPhase("transcribing");
      const out = await cloud;
      if (out?.text) setNotice(`Demo clip transcribed live by ${out.provider === "groq" ? "Groq Whisper" : "ElevenLabs"}.`);
      return out?.text || DEMO_TRANSCRIPT;
    };

    const run = async () => {
      // 1. The spoken note
      const note = await getNote();
      if (!note) return;
      setTranscript(note);
      setSteps({ heard: true, written: true, understood: false });
      setPhase("understanding");
      setPrompt(L.understanding);

      // 2. Extract the card
      const dict = await loadDictionary();
      const res = await extract(applyDictionary(note, dict), today);
      abort();
      // Names fixed on earlier visits are fixed again, whichever script the transcript used.
      const fix = (v: string | null) => (v && dict[v.trim().toLowerCase()]) || v;
      res.card.shop = fix(res.card.shop);
      res.card.contact = fix(res.card.contact);
      setCard(res.card);
      setSource(res.source);
      setSteps({ heard: true, written: true, understood: true });
      if (res.fallbackReason && res.source === "rules" && cfg?.llm.keySet) setNotice("AI was slow, so the built-in parser filled this card.");

      // 3. Read back and correct
      let line = readBack(res.card);
      let confused = 0;
      for (;;) {
        const inp = await askFor(line, yesNo);
        const r = asReply(inp);
        if (r.kind === "yes") break;
        if (r.kind === "patch") {
          await applyPatch(r.patch, r.fields);
          line = changedLine(cardRef.current!, r.fields[0]);
          continue;
        }
        if (r.kind === "no") {
          line = L.whatWrong;
          setNotice("Say only the part that's wrong, like “nahi, Friday”, or tap a line on the card to edit it.");
          continue;
        }
        confused++;
        line = confused > 1 ? readBack(cardRef.current!) : L.notUnderstood;
      }
      setHighlight([]);

      // 4. Fill the gaps one at a time
      const c = () => cardRef.current!;
      if (!c().shop) {
        for (let tries = 0; tries < 3 && !c().shop; tries++) {
          const inp = await askFor(tries ? L.spellIt : L.askShop);
          if (inp.via === "type" || inp.via === "voice") {
            const r = parseReply(inp.text, c(), today, "shop");
            if (r.kind === "patch") await applyPatch(r.patch, r.fields);
          }
          if (c().shop) {
            const ok = asReply(await askFor(say(`${c().shop}. Sahi hai?`, `${c().shop}। सही है?`, `${c().shop}. Is that right?`), yesNo));
            if (ok.kind !== "yes" && ok.kind !== "patch") setCard({ ...c(), shop: null });
            else if (ok.kind === "patch") await applyPatch(ok.patch, ok.fields);
          }
        }
      }
      if (!c().status) {
        const statusChoices: Choice[] = [
          { label: "Hot", value: "hot" },
          { label: "Warm", value: "warm" },
          { label: "Cold", value: "cold" },
        ];
        for (let tries = 0; tries < 2 && !c().status; tries++) {
          const inp = await askFor(L.askStatus, statusChoices);
          if (inp.via === "tap") await applyPatch({ status: inp.value as Status }, ["status"]);
          else {
            const r = parseReply(inp.text, c(), today, "status");
            if (r.kind === "patch") await applyPatch(r.patch, r.fields);
          }
        }
      }
      if (c().status !== "cold" && !c().followUp.date) {
        const thisWeek = (() => {
          const wd = weekdayOf(today);
          return addDays(today, wd >= 5 ? 7 - wd + 1 : Math.min(3, 6 - wd));
        })();
        const whenChoices: Choice[] = [
          { label: "Kal", value: addDays(today, 1) },
          { label: "Parso", value: addDays(today, 2) },
          { label: "Is hafte", value: thisWeek },
          { label: "Skip", value: "skip" },
        ];
        for (let tries = 0; tries < 2 && !c().followUp.date; tries++) {
          const inp = await askFor(res.vagueFollowUp && tries === 0 ? L.askWhenVague : L.askWhen, whenChoices);
          if (inp.via === "tap") {
            if (inp.value === "skip") break;
            await applyPatch({ followUp: { ...c().followUp, date: inp.value!, phrase: inp.text } }, ["followUp"]);
          } else {
            const r = parseReply(inp.text, c(), today, "followUp");
            if (r.kind === "patch") await applyPatch(r.patch, r.fields);
            if (r.kind === "skip") break;
          }
        }
      }
      // Phone: never saved without a digit-by-digit read-back.
      const phoneChoices: Choice[] = [{ label: "Nahi mila", value: "skip" }];
      const askPhone = async () => {
        const r = asReply(await askFor(L.askPhone, phoneChoices), "phone");
        if (r.kind === "patch" && r.patch.phone) await applyPatch({ phone: r.patch.phone }, ["phone"]);
        return r.kind === "patch" && !!r.patch.phone;
      };
      let unclear = false;
      if (c().phone || (await askPhone())) {
        for (let tries = 0; tries < 4 && c().phone; tries++) {
          const ok = asReply(await askFor(tries && unclear ? say(`Samjha nahi. ${confirmPhone(c().phone!).roman}`, `समझा नहीं। ${confirmPhone(c().phone!).deva}`, `Sorry? ${confirmPhone(c().phone!).en}`) : confirmPhone(c().phone!), yesNo), "phone");
          unclear = false;
          if (ok.kind === "yes") break;
          if (ok.kind === "patch" && ok.patch.phone) {
            await applyPatch({ phone: ok.patch.phone }, ["phone"]);
            continue;
          }
          // An unclear answer is asked again; only a clear "no" throws the number away.
          if (ok.kind === "unknown") {
            unclear = true;
            continue;
          }
          setCard({ ...c(), phone: null });
          if (tries < 3 && !(await askPhone())) break;
        }
        // Never keep a number the user did not confirm.
        if (unclear) setCard({ ...c(), phone: null });
      }
      setHighlight([]);

      // 5. Save
      const saved = await upsertLead(c(), note, res.source);
      abort();
      onSaved(saved.leads);
      setChoices([]);
      await sayLine(savedLine(c(), saved.updated, saved.lead.visits));
      setPhase("saved");
    };

    run().catch((e) => {
      if ((e as Error).message !== "closed") {
        console.error(e);
        setError((e as Error).message);
      }
    });
    return () => {
      alive.current = false;
      handleRef.current?.cancel();
      stopSpeaking();
      inputRef.current = null;
    };
    // The conversation runs once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitTyped = () => {
    if (!typed.trim()) return;
    provide({ via: "type", text: typed.trim() });
    setTyped("");
  };

  const saveEdit = (field: FieldKey, value: string) => {
    const c = cardRef.current;
    if (!c) return;
    const v = value.trim() || null;
    if (field === "shop" || field === "contact") learnWord(c[field] as string | null, v);
    if (field === "phone") setCard({ ...c, phone: v ? v.replace(/\D/g, "") : null });
    else if (field === "followUp") {
      const [date, time] = value.split("T");
      setCard({ ...c, followUp: { ...c.followUp, date: date || null, time: time || null, qualifier: time ? (c.followUp.qualifier ?? "at") : null } });
    } else setCard({ ...c, [field]: v });
    setHighlight([field]);
    setEditing(null);
  };

  const listening = phase === "listening";
  const busy = phase === "transcribing" || phase === "understanding";

  return (
    <div className="visit">
      <header className="visit-top">
        <button className="icon-btn" onClick={onClose} aria-label="Close visit">
          {Icon.close(24)}
        </button>
        <h1>{demo ? "Demo visit" : "New visit"}</h1>
        <span className="engine-chip" title="How your voice is being heard">
          {ENGINE_LABEL[engine]}
        </span>
      </header>

      {noisy && listening && (
        <div className="banner warn" role="status">
          <strong>{caption(L.noisy, mode)}.</strong> Keep talking; if the card comes out wrong, say the note again somewhere quieter.
        </div>
      )}
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}

      <section className="stage" aria-live="polite">
        {prompt && (
          <p className={`prompt ${phase === "speaking" ? "speaking" : ""}`}>
            {phase === "speaking" && <span className="prompt-icon">{Icon.speaker(20)}</span>}
            {caption(prompt, mode)}
          </p>
        )}

        {(listening || phase === "demo") && (
          <div className="listen-box">
            <Waveform level={level} active />
            <p className="listen-label">{phase === "demo" ? "Playing demo note" : noteKind === "note" ? "Listening. Stop when you're done." : "Listening…"}</p>
          </div>
        )}

        {busy && (
          <ol className="steps">
            <li className={steps.heard || phase === "transcribing" ? "done" : ""}>Heard you</li>
            <li className={steps.written ? "done" : phase === "transcribing" ? "now" : ""}>Writing it down</li>
            <li className={steps.understood ? "done" : phase === "understanding" ? "now" : ""}>Filling the lead card</li>
          </ol>
        )}

        {(interim || transcript) && (
          <blockquote className="said">
            <span className="said-label">{transcript ? "You said" : "Hearing"}</span>
            {transcript || interim}
          </blockquote>
        )}
        {notice && <p className="notice">{notice}</p>}
      </section>

      {card && (
        <section className="card-wrap">
          <div className="card-meta">
            <span>{phase === "saved" ? "Saved on this phone" : "Tap a line to fix it"}</span>
            {source && <span>Filled by {SOURCE_LABEL[source]}</span>}
          </div>
          <LeadCardView card={card} highlight={highlight} onEdit={phase === "saved" ? undefined : setEditing} />
        </section>
      )}

      {editing && card && <EditField field={editing} card={card} onSave={saveEdit} onCancel={() => setEditing(null)} />}

      <footer className="dock">
        {typing && phase !== "saved" && (
          <form
            className="type-row"
            onSubmit={(e) => {
              e.preventDefault();
              submitTyped();
            }}
          >
            {noteKind === "note" && !transcript ? (
              <textarea value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Sharma Cafe, Rahul bhai, interested hai, Thursday 4 baje ke baad aana…" rows={3} autoFocus />
            ) : (
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type your answer" autoFocus />
            )}
            <button className="btn primary" type="submit" disabled={!typed.trim()}>
              Send
            </button>
          </form>
        )}

        {choices.length > 0 && phase !== "saved" && (
          <div className="choices">
            {choices.map((c) => (
              <button key={c.value} className="btn choice" onClick={() => provide({ via: "tap", text: c.label, value: c.value })}>
                {c.label}
              </button>
            ))}
          </div>
        )}

        <div className="dock-main">
          {phase === "saved" ? (
            <>
              <button className="btn ghost" onClick={onClose}>
                Back to leads
              </button>
              <button className="btn primary" onClick={() => onRestart(false)}>
                {Icon.mic(20)} Next visit
              </button>
            </>
          ) : (
            <>
              <button className={`icon-btn square ${typing ? "on" : ""}`} onClick={() => setTyping((t) => !t)} aria-label="Type instead" aria-pressed={typing}>
                {Icon.keyboard(22)}
              </button>
              {listening && noteKind === "note" ? (
                <button className="btn stop" onClick={() => handleRef.current?.stop()}>
                  {Icon.stop(20)} Done speaking
                </button>
              ) : phase === "waiting" && !typedOnly.current ? (
                <button className="btn mic-wide" onClick={() => provide({ via: "mic", text: "" })}>
                  {Icon.mic(22)} Tap to speak
                </button>
              ) : listening ? (
                <div className="hint-pill live">{Icon.mic(18)} Speak now</div>
              ) : phase === "speaking" ? (
                <button className="btn ghost" onClick={() => stopSpeaking()}>
                  Skip voice
                </button>
              ) : (
                <div className="hint-pill">{busy ? "Working…" : phase === "demo" ? "Demo playing" : " "}</div>
              )}
            </>
          )}
        </div>
      </footer>
    </div>
  );
}

function EditField({ field, card, onSave, onCancel }: { field: FieldKey; card: LeadCard; onSave: (f: FieldKey, v: string) => void; onCancel: () => void }) {
  const initial =
    field === "followUp" ? `${card.followUp.date ?? ""}${card.followUp.time ? `T${card.followUp.time}` : ""}` : field === "phone" ? (card.phone ?? "") : String(card[field] ?? "");
  const [v, setV] = useState(initial);
  const labels: Partial<Record<FieldKey, string>> = { shop: "Shop name", contact: "Contact", decisionMaker: "Who decides", followUp: "Follow-up", phone: "Phone number" };
  return (
    <div className="sheet-backdrop" onClick={onCancel}>
      <form
        className="sheet edit"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onSave(field, v);
        }}
      >
        <label>
          <span>{labels[field] ?? field}</span>
          {field === "followUp" ? (
            <input type="datetime-local" value={v} onChange={(e) => setV(e.target.value)} autoFocus />
          ) : (
            <input value={v} onChange={(e) => setV(e.target.value)} inputMode={field === "phone" ? "tel" : "text"} autoFocus />
          )}
        </label>
        <div className="row-btns">
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
