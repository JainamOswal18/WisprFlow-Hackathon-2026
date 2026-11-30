import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FieldKey, LeadCard, Status } from "../shared/types";
import { groupDigits, shortWhen, statusLabel } from "./lib/lines";

// ---------------------------------------------------------------------------
// Icons (inline so the app works offline and in Docker without a CDN)
// ---------------------------------------------------------------------------

const svg = (path: ReactNode, size = 24) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);
export const Icon = {
  mic: (s?: number) =>
    svg(
      <>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </>,
      s,
    ),
  stop: (s?: number) => svg(<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />, s),
  close: (s?: number) => svg(<path d="M6 6l12 12M18 6L6 18" />, s),
  speaker: (s?: number) =>
    svg(
      <>
        <path d="M4 10v4h4l5 4V6L8 10H4z" />
        <path d="M16.5 8.5a5 5 0 0 1 0 7" />
      </>,
      s,
    ),
  keyboard: (s?: number) =>
    svg(
      <>
        <rect x="2.5" y="6" width="19" height="12" rx="2" />
        <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
      </>,
      s,
    ),
  gear: (s?: number) =>
    svg(
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </>,
      s,
    ),
  phone: (s?: number) =>
    svg(<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" />, s),
  play: (s?: number) => svg(<path d="M7 4.5v15l12.5-7.5L7 4.5z" fill="currentColor" stroke="none" />, s),
  back: (s?: number) => svg(<path d="M15 18l-6-6 6-6" />, s),
  check: (s?: number) => svg(<path d="M5 12.5l4.5 4.5L19 7.5" />, s),
  trash: (s?: number) => svg(<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />, s),
};

// ---------------------------------------------------------------------------
// Live level meter
// ---------------------------------------------------------------------------

export function Waveform({ level, active }: { level: number; active: boolean }) {
  const [bars, setBars] = useState<number[]>(() => new Array(28).fill(0));
  const levelRef = useRef(level);
  levelRef.current = level;
  useEffect(() => {
    if (!active) {
      setBars(new Array(28).fill(0));
      return;
    }
    const iv = setInterval(() => setBars((b) => [...b.slice(1), levelRef.current]), 70);
    return () => clearInterval(iv);
  }, [active]);
  return (
    <div className={`wave ${active ? "on" : ""}`} aria-hidden="true">
      {bars.map((v, i) => (
        <span key={i} style={{ height: `${8 + Math.min(1, v) * 92}%` }} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The lead card, drawn as a page of a sales khata
// ---------------------------------------------------------------------------

export function StatusTag({ status }: { status: Status | null }) {
  if (!status) return <span className="tag tag-none">No status</span>;
  return <span className={`tag tag-${status}`}>{statusLabel[status]}</span>;
}

const Row = ({ label, children, field, highlight, empty }: { label: string; children: ReactNode; field: FieldKey; highlight?: FieldKey[]; empty?: boolean }) => (
  <div className={`row ${highlight?.includes(field) ? "changed" : ""} ${empty ? "empty" : ""}`}>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);

const notSaid = <span className="muted">Not said</span>;

export function LeadCardView({ card, highlight, onEdit }: { card: LeadCard; highlight?: FieldKey[]; onEdit?: (f: FieldKey) => void }) {
  const when = shortWhen(card);
  const edit = (f: FieldKey) => (onEdit ? { role: "button", tabIndex: 0, onClick: () => onEdit(f), onKeyDown: (e: React.KeyboardEvent) => e.key === "Enter" && onEdit(f) } : {});
  const list = (xs: string[]) => (xs.length ? xs.join("; ") : notSaid);
  return (
    <article className="khata" aria-label="Lead card">
      <header className="khata-head" {...edit("shop")}>
        <h3 className={highlight?.includes("shop") ? "changed-text" : ""}>{card.shop ?? <span className="muted">Shop name missing</span>}</h3>
        <StatusTag status={card.status} />
      </header>
      <dl>
        <Row label="Contact" field="contact" highlight={highlight} empty={!card.contact}>
          <span {...edit("contact")}>{card.contact ? `${card.contact}${card.role ? `, ${card.role}` : ""}` : notSaid}</span>
        </Row>
        <Row label="Decides" field="decisionMaker" highlight={highlight} empty={!card.decisionMaker}>
          <span {...edit("decisionMaker")}>{card.decisionMaker ?? notSaid}</span>
        </Row>
        <Row label="Objections" field="objections" highlight={highlight} empty={!card.objections.length}>
          {list(card.objections)}
        </Row>
        <Row label="Asked for" field="askedFor" highlight={highlight} empty={!card.askedFor.length}>
          {list(card.askedFor)}
        </Row>
        <Row label="Promised" field="promises" highlight={highlight} empty={!card.promises.length}>
          {list(card.promises)}
        </Row>
        <Row label="Follow-up" field="followUp" highlight={highlight} empty={!when}>
          <span {...edit("followUp")}>{when ? <strong>{when}</strong> : notSaid}</span>
        </Row>
        <Row label="Phone" field="phone" highlight={highlight} empty={!card.phone}>
          <span {...edit("phone")}>{card.phone ? <span className="digits">{groupDigits(card.phone)}</span> : notSaid}</span>
        </Row>
        {card.salesRead && (
          <Row label="Your read" field="salesRead" highlight={highlight}>
            “{card.salesRead}”
          </Row>
        )}
      </dl>
    </article>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            {Icon.close(22)}
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
