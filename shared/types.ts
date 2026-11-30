export type Status = "hot" | "warm" | "cold";
export type Qualifier = "after" | "before" | "at";

export interface FollowUp {
  /** Resolved calendar date, YYYY-MM-DD, in the user's local time. */
  date: string | null;
  /** 24h time, HH:MM. */
  time: string | null;
  qualifier: Qualifier | null;
  /** The words the user actually said, kept so we never hide a guess. */
  phrase: string | null;
}

export interface LeadCard {
  shop: string | null;
  contact: string | null;
  role: string | null;
  decisionMaker: string | null;
  status: Status | null;
  objections: string[];
  askedFor: string[];
  promises: string[];
  followUp: FollowUp;
  phone: string | null;
  salesRead: string | null;
}

export type FieldKey = keyof LeadCard;

export type ExtractSource = "groq" | "gemini" | "rules";

export interface ExtractResult {
  card: LeadCard;
  source: ExtractSource;
  /** Present when the LLM was tried and failed, so the UI can say why it fell back. */
  fallbackReason?: string;
  /** Follow-up phrase was vague ("baad mein"), so the UI should ask for a day. */
  vagueFollowUp?: boolean;
}

export interface Lead extends LeadCard {
  id: string;
  createdAt: string;
  updatedAt: string;
  transcript: string;
  source: ExtractSource | "manual";
  visits: number;
}

export interface AppConfig {
  stt: { provider: "elevenlabs" | "groq" | null; keySet: boolean };
  llm: { provider: "groq" | "gemini" | null; keySet: boolean; model: string | null };
  tts: { provider: "elevenlabs" | null; keySet: boolean };
}

export const emptyCard = (): LeadCard => ({
  shop: null,
  contact: null,
  role: null,
  decisionMaker: null,
  status: null,
  objections: [],
  askedFor: [],
  promises: [],
  followUp: { date: null, time: null, qualifier: null, phrase: null },
  phone: null,
  salesRead: null,
});
