import { useCallback, useEffect, useRef, useState } from "react";
import { nameScore, parseCommand } from "../shared/parser";
import type { AppConfig, Lead } from "../shared/types";
import { Icon, LeadCardView, Sheet, StatusTag, Waveform } from "./components";
import { caption, followupsLine, groupDigits, localToday, notFoundLine, recapLine, shortWhen, summaryLine, upcoming, type Line } from "./lib/lines";
import { stopSpeaking } from "./lib/speech";
import {
  defaultSettings,
  deleteLead,
  loadLeads,
  loadPending,
  loadSettings,
  removePending,
  saveLeads,
  saveSettings,
  upsertLead,
  type LangMode,
  type Settings,
} from "./lib/store";
import { describeListenError, extract, listen, pickEngine, speak, transcribeBlob, type ListenHandle } from "./lib/voice";
import Visit from "./Visit";

type Screen = { kind: "home" } | { kind: "visit"; demo: boolean; key: number } | { kind: "lead"; id: string };

interface Answer {
  heard: string;
  line: Line;
  leads?: Lead[];
}

const LANGS: Array<{ id: LangMode; label: string }> = [
  { id: "hinglish", label: "Hinglish" },
  { id: "hi", label: "हिंदी" },
  { id: "mr", label: "मराठी" },
  { id: "en", label: "English" },
];

export default function App() {
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [cfgError, setCfgError] = useState(false);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [ready, setReady] = useState(false);
  const [screen, setScreen] = useState<Screen>({ kind: "home" });
  const [showSettings, setShowSettings] = useState(false);
  const [asking, setAsking] = useState<"idle" | "listening" | "thinking">("idle");
  const [askLevel, setAskLevel] = useState(0);
  const [askInterim, setAskInterim] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [askTyping, setAskTyping] = useState(false);
  const [askTyped, setAskTyped] = useState("");
  const [pending, setPending] = useState(0);
  const askHandle = useRef<ListenHandle | null>(null);

  useEffect(() => {
    (async () => {
      setSettings(await loadSettings());
      setLeads(await loadLeads());
      setPending((await loadPending()).length);
      setReady(true);
    })();
    fetch("/api/config")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setCfg)
      .catch(() => setCfgError(true));
  }, []);

  const updateSettings = (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveSettings(next);
  };

  // Notes recorded offline are processed as soon as the connection is back.
  const processPending = useCallback(async () => {
    if (!navigator.onLine) return;
    const list = await loadPending();
    for (const p of list) {
      try {
        const t = await transcribeBlob(p.audio, settings.lang);
        if (t.text) {
          const res = await extract(t.text, localToday());
          const saved = await upsertLead(res.card, t.text, res.source);
          setLeads(saved.leads);
        }
        await removePending(p.id);
      } catch {
        break;
      }
    }
    setPending((await loadPending()).length);
  }, [settings.lang]);
  useEffect(() => {
    processPending();
    window.addEventListener("online", processPending);
    return () => window.removeEventListener("online", processPending);
  }, [processPending]);

  const engine = pickEngine(cfg, settings);

  // ---------------------------------------------------------------------------
  // Spoken questions on the home screen
  // ---------------------------------------------------------------------------

  const respond = async (heard: string) => {
    setAsking("thinking");
    const cmd = parseCommand(heard);
    let out: Answer;
    if (cmd.kind === "summary") out = { heard, line: summaryLine(leads) };
    else if (cmd.kind === "followups") out = { heard, line: followupsLine(leads), leads: upcoming(leads).slice(0, 5) };
    else if (cmd.kind === "recap") {
      const scored = leads
        .map((l) => ({ l, s: Math.max(nameScore(cmd.query, l.shop ?? ""), nameScore(cmd.query, l.contact ?? "") * 0.95) }))
        .sort((a, b) => b.s - a.s);
      const best = scored[0];
      out = best && best.s >= 0.6 ? { heard, line: recapLine(best.l), leads: [best.l] } : { heard, line: notFoundLine(cmd.query || heard) };
    } else {
      // Anything else is treated as the start of a new visit.
      setAsking("idle");
      setScreen({ kind: "visit", demo: false, key: Date.now() });
      return;
    }
    setAnswer(out);
    setAsking("idle");
    await speak(out.line, settings.lang, !settings.phoneVoice);
  };

  const startAsk = async () => {
    if (asking === "listening") {
      askHandle.current?.stop();
      return;
    }
    stopSpeaking();
    setAnswer(null);
    setAskError(null);
    setAskInterim("");
    if (engine === "none") {
      setAskTyping(true);
      return;
    }
    setAsking("listening");
    const h = listen(engine, settings.lang, "short", { onLevel: setAskLevel, onInterim: setAskInterim });
    askHandle.current = h;
    try {
      const r = await h.promise;
      if (!r.text.trim()) {
        setAsking("idle");
        setAskError("I didn't hear anything. Tap the mic and ask again.");
        return;
      }
      await respond(r.text);
    } catch (e) {
      setAsking("idle");
      const { message, micBlocked } = describeListenError(e);
      setAskError(message);
      if (micBlocked) setAskTyping(true);
    } finally {
      askHandle.current = null;
      setAskLevel(0);
    }
  };

  const openVisit = (demo: boolean) => {
    stopSpeaking();
    setAnswer(null);
    setScreen({ kind: "visit", demo, key: Date.now() });
  };

  if (screen.kind === "visit")
    return (
      <Visit
        key={screen.key}
        cfg={cfg}
        settings={settings}
        demo={screen.demo}
        onSaved={setLeads}
        onClose={() => setScreen({ kind: "home" })}
        onRestart={(demo) => openVisit(demo)}
      />
    );

  if (screen.kind === "lead") {
    const lead = leads.find((l) => l.id === screen.id);
    if (lead)
      return (
        <LeadDetail
          lead={lead}
          settings={settings}
          onBack={() => setScreen({ kind: "home" })}
          onChange={async (patch) => {
            const next = leads.map((l) => (l.id === lead.id ? { ...l, ...patch, updatedAt: new Date().toISOString() } : l));
            setLeads(next);
            await saveLeads(next);
          }}
          onDelete={async () => {
            setLeads(await deleteLead(lead.id));
            setScreen({ kind: "home" });
          }}
        />
      );
  }

  const due = upcoming(leads);
  const today = localToday();
  const dueToday = due.filter((l) => l.followUp.date === today);

  return (
    <div className="home">
      <header className="top">
        <div className="brand">
          <span className="brand-name">PichliBaat</span>
          <span className="brand-sub">पिछली बात · voice notes for field sales</span>
        </div>
        <button className="icon-btn" onClick={() => setShowSettings(true)} aria-label="Settings and voice status">
          {Icon.gear(22)}
        </button>
      </header>

      {cfgError && <div className="banner warn">Can't reach the PichliBaat server. Voice still works with your browser; cards are filled on this device.</div>}
      {pending > 0 && (
        <div className="banner warn">
          {pending} note{pending > 1 ? "s" : ""} recorded offline. They'll be processed when you're back online.
        </div>
      )}

      <section className="hero">
        <p className="hero-line">Dukaan se nikle? Jo hua, bol dijiye.</p>
        <button className="mic-big" onClick={() => openVisit(false)} aria-label="Start a new visit note">
          {Icon.mic(52)}
        </button>
        <p className="hero-label">New visit</p>
        <p className="hero-help">Say the shop, who you met, what they want and when to come back. Hinglish, Hindi, Marathi or English.</p>
        <button className="link-btn" onClick={() => openVisit(true)}>
          {Icon.play(16)} No mic? Play the demo visit
        </button>
      </section>

      <section className="ask">
        <div className="ask-row">
          <button className={`ask-mic ${asking === "listening" ? "on" : ""}`} onClick={startAsk} aria-label={asking === "listening" ? "Stop listening" : "Ask PichliBaat"}>
            {asking === "listening" ? Icon.stop(22) : Icon.mic(22)}
          </button>
          <div className="ask-text">
            {asking === "listening" ? (
              <>
                <Waveform level={askLevel} active />
                {askInterim && <span className="ask-interim">{askInterim}</span>}
              </>
            ) : asking === "thinking" ? (
              <span>Looking it up…</span>
            ) : (
              <>
                <strong>Ask before you go back</strong>
                <span className="muted">“Sharma Cafe ke baare mein batao” · “Aaj ka summary” · “Pehle kisko jaana hai?”</span>
              </>
            )}
          </div>
          <button className={`icon-btn square ${askTyping ? "on" : ""}`} onClick={() => setAskTyping((t) => !t)} aria-label="Type a question">
            {Icon.keyboard(20)}
          </button>
        </div>
        {askTyping && (
          <form
            className="type-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (askTyped.trim()) respond(askTyped.trim());
              setAskTyped("");
            }}
          >
            <input value={askTyped} onChange={(e) => setAskTyped(e.target.value)} placeholder="Sharma Cafe ke baare mein batao" autoFocus />
            <button className="btn primary" type="submit">
              Ask
            </button>
          </form>
        )}
        {askError && <p className="ask-error">{askError}</p>}
        {answer && (
          <div className="answer" aria-live="polite">
            <p className="answer-heard">You asked: “{answer.heard}”</p>
            <p className="answer-line">
              <span className="prompt-icon">{Icon.speaker(18)}</span>
              {caption(answer.line, settings.lang)}
            </p>
            <div className="answer-actions">
              <button className="btn ghost small" onClick={() => speak(answer.line, settings.lang, !settings.phoneVoice)}>
                Play again
              </button>
              {answer.leads?.length === 1 && (
                <button className="btn ghost small" onClick={() => setScreen({ kind: "lead", id: answer.leads![0].id })}>
                  Open card
                </button>
              )}
              <button className="btn ghost small" onClick={() => setAnswer(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}
      </section>

      {ready && leads.length === 0 && !settings.onboarded && (
        <section className="howto">
          <h2>How it works</h2>
          <ol>
            <li>
              <strong>Speak after each visit.</strong> 20 seconds, in your own words, between shops.
            </li>
            <li>
              <strong>Check the card by voice.</strong> PichliBaat reads it back. Say “haan”, or fix one thing: “nahi, Friday”.
            </li>
            <li>
              <strong>Ask before you go back.</strong> “Sharma Cafe ke baare mein batao” plays a short recap.
            </li>
          </ol>
          <button className="btn ghost small" onClick={() => updateSettings({ onboarded: true })}>
            Got it
          </button>
        </section>
      )}

      <section className="ledger">
        <div className="ledger-head">
          <h2>Follow-ups</h2>
          <span className="count">{dueToday.length ? `${dueToday.length} today` : due.length ? `${due.length} coming up` : ""}</span>
        </div>
        {due.length === 0 ? (
          <p className="empty">{leads.length ? "No follow-ups scheduled." : "Your callbacks will line up here, sorted by time."}</p>
        ) : (
          <ul className="lines">
            {due.slice(0, 6).map((l) => (
              <li key={l.id}>
                <button className="line" onClick={() => setScreen({ kind: "lead", id: l.id })}>
                  <span className="line-when">{shortWhen(l)}</span>
                  <span className="line-shop">{l.shop ?? "Unnamed shop"}</span>
                  <StatusTag status={l.status} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ledger">
        <div className="ledger-head">
          <h2>All leads</h2>
          <span className="count">{leads.length || ""}</span>
        </div>
        {leads.length === 0 ? (
          <p className="empty">No leads yet. Tap the red mic after your next visit, or play the demo.</p>
        ) : (
          <ul className="lines">
            {leads.map((l) => (
              <li key={l.id}>
                <button className="line" onClick={() => setScreen({ kind: "lead", id: l.id })}>
                  <span className="line-shop">
                    {l.shop ?? "Unnamed shop"}
                    <small>{[l.contact, l.askedFor[0] ?? l.objections[0]].filter(Boolean).join(" · ")}</small>
                  </span>
                  <StatusTag status={l.status} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="foot">Lead cards stay on this phone. Audio is deleted after it's written down.</footer>

      {showSettings && (
        <SettingsSheet
          cfg={cfg}
          settings={settings}
          engine={engine}
          onChange={updateSettings}
          onClose={() => setShowSettings(false)}
          onClear={async () => {
            await saveLeads([]);
            setLeads([]);
            setShowSettings(false);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function LeadDetail({ lead, settings, onBack, onChange, onDelete }: { lead: Lead; settings: Settings; onBack: () => void; onChange: (p: Partial<Lead>) => void; onDelete: () => void }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState<keyof Lead | null>(null);
  const [value, setValue] = useState("");
  const recap = recapLine(lead);
  useEffect(() => () => stopSpeaking(), []);
  const startEdit = (f: keyof Lead) => {
    setEditing(f);
    const v = f === "followUp" ? `${lead.followUp.date ?? ""}${lead.followUp.time ? `T${lead.followUp.time}` : ""}` : String(lead[f] ?? "");
    setValue(v);
  };
  return (
    <div className="detail">
      <header className="visit-top">
        <button className="icon-btn" onClick={onBack} aria-label="Back">
          {Icon.back(24)}
        </button>
        <h1>{lead.shop ?? "Lead"}</h1>
        <span className="engine-chip">{lead.visits > 1 ? `${lead.visits} visits` : "1 visit"}</span>
      </header>
      <div className="detail-actions">
        <button className="btn primary" onClick={() => speak(recap, settings.lang, !settings.phoneVoice)}>
          {Icon.speaker(20)} Play recap
        </button>
        {lead.phone && (
          <a className="btn ghost" href={`tel:${lead.phone}`}>
            {Icon.phone(18)} Call {groupDigits(lead.phone)}
          </a>
        )}
      </div>
      <p className="recap-text">{caption(recap, settings.lang)}</p>
      <div className="status-pick" role="group" aria-label="Status">
        {(["hot", "warm", "cold"] as const).map((s) => (
          <button key={s} className={`tag tag-${s} ${lead.status === s ? "picked" : ""}`} onClick={() => onChange({ status: s })} aria-pressed={lead.status === s}>
            {s[0].toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>
      <LeadCardView card={lead} onEdit={(f) => startEdit(f)} />
      <details className="transcript">
        <summary>What you said</summary>
        <p>{lead.transcript}</p>
      </details>
      <div className="danger">
        {confirmDelete ? (
          <>
            <span>Delete this lead from the phone? This can't be undone.</span>
            <button className="btn danger-btn" onClick={onDelete}>
              Delete
            </button>
            <button className="btn ghost" onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
          </>
        ) : (
          <button className="btn ghost small" onClick={() => setConfirmDelete(true)}>
            {Icon.trash(16)} Delete lead
          </button>
        )}
      </div>
      {editing && (
        <div className="sheet-backdrop" onClick={() => setEditing(null)}>
          <form
            className="sheet edit"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const v = value.trim() || null;
              if (editing === "followUp") {
                const [date, time] = value.split("T");
                onChange({ followUp: { ...lead.followUp, date: date || null, time: time || null } });
              } else if (editing === "phone") onChange({ phone: v ? v.replace(/\D/g, "") : null });
              else onChange({ [editing]: v } as Partial<Lead>);
              setEditing(null);
            }}
          >
            <label>
              <span>Edit</span>
              {editing === "followUp" ? (
                <input type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
              ) : (
                <input value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
              )}
            </label>
            <div className="row-btns">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button type="submit" className="btn primary">
                Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function SettingsSheet({
  cfg,
  settings,
  engine,
  onChange,
  onClose,
  onClear,
}: {
  cfg: AppConfig | null;
  settings: Settings;
  engine: ReturnType<typeof pickEngine>;
  onChange: (p: Partial<Settings>) => void;
  onClose: () => void;
  onClear: () => void;
}) {
  const [confirmClear, setConfirmClear] = useState(false);
  const sttName = cfg?.stt.provider === "elevenlabs" ? "ElevenLabs Scribe" : cfg?.stt.provider === "groq" ? "Groq Whisper" : null;
  const llmName = cfg?.llm.provider === "groq" ? `Groq (${cfg.llm.model})` : cfg?.llm.provider === "gemini" ? `Gemini (${cfg.llm.model})` : null;
  return (
    <Sheet title="Settings" onClose={onClose}>
      <div className="setting">
        <h3>Language you speak</h3>
        <div className="seg" role="radiogroup">
          {LANGS.map((l) => (
            <button key={l.id} role="radio" aria-checked={settings.lang === l.id} className={settings.lang === l.id ? "on" : ""} onClick={() => onChange({ lang: l.id })}>
              {l.label}
            </button>
          ))}
        </div>
        <p className="muted small">PichliBaat answers in this language. Cloud speech understands mixed languages on its own.</p>
      </div>

      <div className="setting">
        <h3>Voice status</h3>
        <dl className="status-list">
          <div>
            <dt>Speech to text</dt>
            <dd>{sttName ? <span className="ok">{sttName}</span> : <span className="unset">key not set</span>}</dd>
          </div>
          <div>
            <dt>Lead card</dt>
            <dd>{llmName ? <span className="ok">{llmName}</span> : <span className="unset">key not set</span>} + built-in parser</dd>
          </div>
          <div>
            <dt>Spoken replies</dt>
            <dd>{!settings.phoneVoice && cfg?.tts.keySet ? <span className="ok">ElevenLabs voice</span> : "Phone voice"}</dd>
          </div>
          <div>
            <dt>Listening with</dt>
            <dd>{engine === "cloud" ? "Cloud speech" : engine === "device" ? "This browser's speech recognition" : "Typing only (no speech support)"}</dd>
          </div>
        </dl>
        {!cfg?.stt.keySet && <p className="muted small">With no key set, PichliBaat uses your browser's speech recognition. Add keys in .env for better Hinglish accuracy.</p>}
      </div>

      <div className="setting">
        <h3>Recognition</h3>
        <label className="toggle">
          <input type="checkbox" checked={settings.engine === "device"} onChange={(e) => onChange({ engine: e.target.checked ? "device" : "auto" })} />
          <span>Use this browser's speech recognition instead of cloud</span>
        </label>
        {cfg?.tts.keySet && (
          <label className="toggle">
            <input type="checkbox" checked={!settings.phoneVoice} onChange={(e) => onChange({ phoneVoice: !e.target.checked })} />
            <span>Use the ElevenLabs voice for replies</span>
          </label>
        )}
      </div>

      <div className="setting">
        <h3>Your data</h3>
        {confirmClear ? (
          <div className="danger">
            <span>Delete every lead on this phone? This can't be undone.</span>
            <button className="btn danger-btn" onClick={onClear}>
              Delete all
            </button>
            <button className="btn ghost" onClick={() => setConfirmClear(false)}>
              Keep
            </button>
          </div>
        ) : (
          <button className="btn ghost small" onClick={() => setConfirmClear(true)}>
            {Icon.trash(16)} Delete all leads
          </button>
        )}
      </div>
    </Sheet>
  );
}

