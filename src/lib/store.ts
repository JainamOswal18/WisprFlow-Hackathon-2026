import { createStore, del, get, set } from "idb-keyval";
import { nameScore } from "../../shared/parser";
import type { Lead, LeadCard } from "../../shared/types";

const db = createStore("pichlibaat", "kv");

export type LangMode = "hinglish" | "hi" | "mr" | "en";
export interface Settings {
  lang: LangMode;
  /** "auto" uses ElevenLabs when its key is set, else the browser. */
  engine: "auto" | "device";
  /** Use the phone's own voice even when the ElevenLabs voice is available. */
  phoneVoice: boolean;
  onboarded: boolean;
}
export const defaultSettings: Settings = { lang: "hinglish", engine: "auto", phoneVoice: false, onboarded: false };

export const loadSettings = async (): Promise<Settings> => ({ ...defaultSettings, ...((await get("settings", db)) ?? {}) });
export const saveSettings = (s: Settings) => set("settings", s, db);

export const loadLeads = async (): Promise<Lead[]> => (await get<Lead[]>("leads", db)) ?? [];
export const saveLeads = (leads: Lead[]) => set("leads", leads, db);

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Finds an existing lead for the same shop, so a second visit updates it instead of duplicating. */
export function findSameShop(leads: Lead[], shop: string | null): Lead | null {
  if (!shop) return null;
  let best: Lead | null = null;
  let bestScore = 0;
  for (const l of leads) {
    if (!l.shop) continue;
    const s = nameScore(shop, l.shop);
    if (s > bestScore) {
      best = l;
      bestScore = s;
    }
  }
  return bestScore >= 0.86 ? best : null;
}

/** Saves a confirmed card, merging into the same shop's lead if one exists. */
export async function upsertLead(card: LeadCard, transcript: string, source: Lead["source"]): Promise<{ lead: Lead; updated: boolean; leads: Lead[] }> {
  const leads = await loadLeads();
  const now = new Date().toISOString();
  const existing = findSameShop(leads, card.shop);
  if (existing) {
    const merged: Lead = {
      ...existing,
      shop: card.shop ?? existing.shop,
      contact: card.contact ?? existing.contact,
      role: card.role ?? existing.role,
      decisionMaker: card.decisionMaker ?? existing.decisionMaker,
      status: card.status ?? existing.status,
      objections: card.objections.length ? card.objections : existing.objections,
      askedFor: card.askedFor.length ? card.askedFor : existing.askedFor,
      promises: card.promises.length ? card.promises : existing.promises,
      followUp: card.followUp.date || card.followUp.time ? card.followUp : existing.followUp,
      phone: card.phone ?? existing.phone,
      salesRead: card.salesRead ?? existing.salesRead,
      transcript: `${transcript}\n\n— earlier visit —\n${existing.transcript}`,
      updatedAt: now,
      visits: existing.visits + 1,
      source,
    };
    const next = [merged, ...leads.filter((l) => l.id !== existing.id)];
    await saveLeads(next);
    return { lead: merged, updated: true, leads: next };
  }
  const lead: Lead = { ...card, id: uid(), createdAt: now, updatedAt: now, transcript, source, visits: 1 };
  const next = [lead, ...leads];
  await saveLeads(next);
  return { lead, updated: false, leads: next };
}

export async function updateLead(id: string, patch: Partial<Lead>): Promise<Lead[]> {
  const leads = await loadLeads();
  const next = leads.map((l) => (l.id === id ? { ...l, ...patch, updatedAt: new Date().toISOString() } : l));
  await saveLeads(next);
  return next;
}

export async function deleteLead(id: string): Promise<Lead[]> {
  const next = (await loadLeads()).filter((l) => l.id !== id);
  await saveLeads(next);
  return next;
}

// ---------------------------------------------------------------------------
// Personal dictionary: names the user corrected are fixed in later transcripts.
// ---------------------------------------------------------------------------

export type Dictionary = Record<string, string>;
export const loadDictionary = async (): Promise<Dictionary> => (await get<Dictionary>("dictionary", db)) ?? {};
export async function learnWord(heard: string | null, correct: string | null) {
  if (!heard || !correct || heard.trim().toLowerCase() === correct.trim().toLowerCase()) return;
  const dict = await loadDictionary();
  dict[heard.trim().toLowerCase()] = correct.trim();
  await set("dictionary", dict, db);
}
export function applyDictionary(text: string, dict: Dictionary): string {
  let out = text;
  for (const [heard, correct] of Object.entries(dict)) {
    const safe = heard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{M}])${safe}(?![\\p{L}\\p{M}])`, "giu"), correct);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Offline queue: notes recorded without internet are processed when it returns.
// ---------------------------------------------------------------------------

export interface PendingNote {
  id: string;
  createdAt: string;
  audio: Blob;
}
export const loadPending = async (): Promise<PendingNote[]> => (await get<PendingNote[]>("pending", db)) ?? [];
export async function addPending(audio: Blob) {
  const list = await loadPending();
  list.push({ id: uid(), createdAt: new Date().toISOString(), audio });
  await set("pending", list, db);
}
export async function removePending(id: string) {
  const list = (await loadPending()).filter((p) => p.id !== id);
  if (list.length) await set("pending", list, db);
  else await del("pending", db);
}
