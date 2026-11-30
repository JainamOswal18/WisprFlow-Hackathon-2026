/**
 * Everything PichliBaat says, in three registers:
 *   roman: Hinglish in Roman script, shown on screen in Hinglish mode
 *   deva:  Hindi/Marathi in Devanagari, which Indian device voices pronounce far better
 *   en:    Indian English
 */
import type { Lead, LeadCard, Status } from "../../shared/types";
import type { LangMode } from "./store";

export interface Line {
  roman: string;
  deva: string;
  en: string;
  mr?: string;
}

export const say = (roman: string, deva: string, en: string, mr?: string): Line => ({ roman, deva, en, mr });

/** Text to show on screen. */
export const caption = (l: Line, mode: LangMode) => (mode === "en" ? l.en : mode === "hi" ? l.deva : mode === "mr" ? (l.mr ?? l.deva) : l.roman);
/** Text to hand to the voice. Hinglish is spoken from Devanagari for better pronunciation. */
export const spoken = (l: Line, mode: LangMode) => (mode === "en" ? l.en : mode === "mr" ? (l.mr ?? l.deva) : l.deva);
export const voiceLang = (mode: LangMode) => (mode === "en" ? "en-IN" : mode === "mr" ? "mr-IN" : "hi-IN");
/** Browser recogniser language. Hinglish works best as en-IN: it keeps Roman script. */
export const recogLang = (mode: LangMode) => (mode === "hi" ? "hi-IN" : mode === "mr" ? "mr-IN" : "en-IN");

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const DAY_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_ROMAN = ["Ravivaar", "Somvaar", "Mangalvaar", "Budhvaar", "Guruvaar", "Shukravaar", "Shanivaar"];
const DAY_DEVA = ["रविवार", "सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार"];
const MONTH_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_DEVA = ["जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर"];

export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const parts = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return { y, m, d, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
};
const daysFromToday = (iso: string) => {
  const a = parts(localToday());
  const b = parts(iso);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
};

function clock(time: string) {
  const [h, m] = time.split(":").map(Number);
  const h12 = h % 12 || 12;
  const mm = m ? `:${String(m).padStart(2, "0")}` : "";
  const partRoman = h < 12 ? "subah" : h < 16 ? "dopahar" : h < 20 ? "shaam" : "raat";
  const partDeva = h < 12 ? "सुबह" : h < 16 ? "दोपहर" : h < 20 ? "शाम" : "रात";
  const partMr = h < 12 ? "सकाळी" : h < 16 ? "दुपारी" : h < 20 ? "संध्याकाळी" : "रात्री";
  return { h12, mm, partRoman, partDeva, partMr, en: `${h12}${mm} ${h < 12 ? "am" : "pm"}` };
}

/** "Thu, 3 Dec, after 4 pm" for the card. */
export function shortWhen(card: Pick<LeadCard, "followUp">): string | null {
  const { date, time, qualifier } = card.followUp;
  if (!date && !time) return null;
  const out: string[] = [];
  if (date) {
    const p = parts(date);
    const rel = daysFromToday(date);
    out.push(rel === 0 ? "Today" : rel === 1 ? "Tomorrow" : `${DAY_EN[p.wd].slice(0, 3)}, ${p.d} ${MONTH_EN[p.m - 1].slice(0, 3)}`);
  }
  if (time) out.push(`${qualifier === "after" ? "after " : qualifier === "before" ? "before " : ""}${clock(time).en}`);
  return out.join(", ");
}

export function whenLine(card: Pick<LeadCard, "followUp">): Line | null {
  const { date, time, qualifier } = card.followUp;
  if (!date && !time) return null;
  let r = "",
    dv = "",
    en = "",
    mr = "";
  if (date) {
    const p = parts(date);
    const rel = daysFromToday(date);
    r = rel === 0 ? "aaj" : rel === 1 ? "kal" : `${DAY_ROMAN[p.wd]}, ${p.d} ${MONTH_EN[p.m - 1]}`;
    dv = rel === 0 ? "आज" : rel === 1 ? "कल" : `${DAY_DEVA[p.wd]}, ${p.d} ${MONTH_DEVA[p.m - 1]}`;
    mr = rel === 0 ? "आज" : rel === 1 ? "उद्या" : `${DAY_DEVA[p.wd]}, ${p.d} ${MONTH_DEVA[p.m - 1]}`;
    en = rel === 0 ? "today" : rel === 1 ? "tomorrow" : `${DAY_EN[p.wd]} ${p.d} ${MONTH_EN[p.m - 1]}`;
  }
  if (time) {
    const c = clock(time);
    const after = qualifier === "after";
    const before = qualifier === "before";
    r += ` ${c.partRoman} ${c.h12}${c.mm} baje${after ? " ke baad" : before ? " se pehle" : ""}`;
    dv += ` ${c.partDeva} ${c.h12}${c.mm} बजे${after ? " के बाद" : before ? " से पहले" : ""}`;
    mr += ` ${c.partMr} ${c.h12}${c.mm} वाजता${after ? " नंतर" : before ? " आधी" : ""}`;
    en += `${en ? ", " : ""}${after ? "after " : before ? "before " : "at "}${c.en}`;
  }
  return say(r.trim(), dv.trim(), en.trim(), mr.trim());
}

// ---------------------------------------------------------------------------
// Visit conversation
// ---------------------------------------------------------------------------

const statusLine: Record<Status, Line> = {
  hot: say("Hot lead hai", "हॉट लीड है", "Hot lead", "हॉट लीड आहे"),
  warm: say("Interested hai", "इंटरेस्टेड हैं", "Interested", "इंटरेस्टेड आहेत"),
  cold: say("Abhi mana kiya", "अभी मना किया", "Said no for now", "सध्या नाही म्हणाले"),
};
export const statusLabel: Record<Status, string> = { hot: "Hot", warm: "Warm", cold: "Cold" };

const join = (...xs: Array<string | null | undefined | false>) => xs.filter(Boolean).join(", ");

/** The two-sentence read-back from the PRD, ending in "Sahi hai?". */
export function readBack(card: LeadCard): Line {
  const who = join(card.shop, card.contact);
  const st = card.status ? statusLine[card.status] : null;
  const rawNeed = card.askedFor[0] ?? card.objections[0] ?? null;
  // Mid-sentence, "Menu in Marathi" reads better as "menu in Marathi".
  const need = rawNeed && card.status ? rawNeed[0].toLowerCase() + rawNeed.slice(1) : rawNeed;
  const when = whenLine(card);
  const s1 = say(`${who}.`, `${who}.`, `${who}.`, `${who}.`);
  const s2 = say(
    join(st?.roman, need) + ".",
    join(st?.deva, need) + "।",
    join(st?.en, need) + ".",
    join(st?.mr, need) + "।",
  );
  const s3 = when
    ? say(`Follow-up ${when.roman}.`, `फॉलो-अप ${when.deva}।`, `Follow-up ${when.en}.`, `फॉलो-अप ${when.mr}।`)
    : say("", "", "", "");
  const q = say("Sahi hai?", "सही है?", "Is that right?", "बरोबर आहे?");
  const lines = [s1, st || need ? s2 : null, s3, q].filter(Boolean) as Line[];
  return {
    roman: lines.map((l) => l.roman).filter(Boolean).join(" "),
    deva: lines.map((l) => l.deva).filter(Boolean).join(" "),
    en: lines.map((l) => l.en).filter(Boolean).join(" "),
    mr: lines.map((l) => l.mr ?? l.deva).filter(Boolean).join(" "),
  };
}

export function changedLine(card: LeadCard, field: keyof LeadCard): Line {
  const q = say("Ab sahi hai?", "अब सही है?", "Is that right now?", "आता बरोबर आहे?");
  let body: Line;
  if (field === "followUp") {
    const w = whenLine(card);
    body = w ? say(`Theek hai, follow-up ${w.roman}.`, `ठीक है, फॉलो-अप ${w.deva}।`, `Okay, follow-up ${w.en}.`, `ठीक आहे, फॉलो-अप ${w.mr}।`) : say("Theek hai.", "ठीक है।", "Okay.");
  } else if (field === "phone" && card.phone) {
    const d = digitsLine(card.phone);
    body = say(`Number ${d.roman}.`, `नंबर ${d.deva}।`, `Number ${d.en}.`);
  } else if (field === "status" && card.status) {
    body = say(`Status ${statusLabel[card.status]}.`, `स्टेटस ${statusLabel[card.status]}।`, `Status ${statusLabel[card.status]}.`);
  } else {
    const v = String(card[field] ?? "");
    body = say(`Theek hai, ${v}.`, `ठीक है, ${v}।`, `Okay, ${v}.`, `ठीक आहे, ${v}।`);
  }
  return { roman: `${body.roman} ${q.roman}`, deva: `${body.deva} ${q.deva}`, en: `${body.en} ${q.en}`, mr: `${body.mr ?? body.deva} ${q.mr}` };
}

/** Phone digits read back in groups of three, as the PRD asks. */
export function digitsLine(phone: string): Line {
  const groups = phone.match(/\d{1,3}/g) ?? [];
  const spokenGroups = groups.map((g) => g.split("").join(" ")).join(", ");
  const shown = groups.join(" · ");
  // Caption shows "982 · 204 · 561 · 7"; the voice reads each digit, grouped in threes.
  return { roman: shown, deva: spokenGroups, en: spokenGroups, mr: spokenGroups };
}
/** Display form: Indian mobiles as 98220 45617; others in threes. */
export const groupDigits = (phone: string) => (phone.length === 10 ? `${phone.slice(0, 5)} ${phone.slice(5)}` : (phone.match(/\d{1,3}/g) ?? []).join(" "));

export const L = {
  notePrompt: say(
    "Boliye, visit mein kya hua. Dukaan ka naam, kaun mila, kya chahiye, kab aana hai.",
    "बोलिए, विज़िट में क्या हुआ। दुकान का नाम, कौन मिला, क्या चाहिए, कब आना है।",
    "Tell me what happened at the visit: shop name, who you met, what they want, when to return.",
    "सांगा, भेटीत काय झालं। दुकानाचं नाव, कोण भेटलं, काय हवंय, कधी यायचं।",
  ),
  understanding: say("Samajh raha hoon…", "समझ रहा हूँ…", "Working it out…", "समजून घेतोय…"),
  noSpeech: say("Kuch suna nahi. Phir se boliye.", "कुछ सुना नहीं। फिर से बोलिए।", "I didn't hear anything. Please say it again.", "काही ऐकू आलं नाही. पुन्हा सांगा."),
  tapToSpeak: say("Jab tayyar ho, mic dabaiye.", "जब तैयार हों, माइक दबाइए।", "Tap the mic when you're ready.", "तयार असाल तेव्हा माइक दाबा."),
  notUnderstood: say("Samjha nahi. Haan boliye, ya jo galat hai woh boliye.", "समझा नहीं। हाँ बोलिए, या जो गलत है वो बोलिए।", "Sorry, I didn't get that. Say yes, or say what is wrong.", "समजलं नाही. हो म्हणा, किंवा काय चुकलं ते सांगा."),
  whatWrong: say("Kya galat hai? Bas woh boliye.", "क्या गलत है? बस वो बोलिए।", "What's wrong? Just say that part.", "काय चुकलं? फक्त ते सांगा."),
  askShop: say("Dukaan ka naam kya hai?", "दुकान का नाम क्या है?", "What's the shop's name?", "दुकानाचं नाव काय?"),
  askStatus: say("Lead kaisi hai: hot, warm, ya cold?", "लीड कैसी है: हॉट, वार्म, या कोल्ड?", "How is the lead: hot, warm or cold?", "लीड कशी आहे: हॉट, वार्म की कोल्ड?"),
  askWhen: say("Kab aana hai?", "कब आना है?", "When should you go back?", "कधी यायचं?"),
  askWhenVague: say("'Baad mein' kab? Din boliye: kal, parso, ya koi din.", "'बाद में' कब? दिन बोलिए: कल, परसों, या कोई दिन।", "'Later' when? Say a day: tomorrow, day after, or a weekday.", "'नंतर' म्हणजे कधी? दिवस सांगा: उद्या, परवा, किंवा वार."),
  askPhone: say("Phone number mila?", "फ़ोन नंबर मिला?", "Did you get a phone number?", "फोन नंबर मिळाला?"),
  spellIt: say("Spelling bol dijiye, ya type kar dijiye.", "स्पेलिंग बोल दीजिए, या टाइप कर दीजिए।", "Spell it out, or type it.", "स्पेलिंग सांगा, किंवा टाइप करा."),
  noisy: say("Bahut shor hai", "बहुत शोर है", "It's very noisy here", "खूप आवाज आहे"),
};

export function confirmPhone(phone: string): Line {
  const d = digitsLine(phone);
  return say(`Number ${d.roman}. Sahi hai?`, `नंबर ${d.deva}। सही है?`, `Number ${d.en}. Is that right?`, `नंबर ${d.deva}. बरोबर आहे?`);
}

export function savedLine(card: LeadCard, updated: boolean, visits: number): Line {
  const w = whenLine(card);
  const shop = card.shop ?? "Lead";
  if (updated)
    return say(
      `${shop} update ho gaya, yeh ${visits}va visit tha.${w ? ` Agla follow-up ${w.roman}.` : ""}`,
      `${shop} अपडेट हो गया, यह ${visits}वाँ विज़िट था।${w ? ` अगला फॉलो-अप ${w.deva}।` : ""}`,
      `${shop} updated, visit number ${visits}.${w ? ` Next follow-up ${w.en}.` : ""}`,
    );
  return say(
    `Save ho gaya.${w ? ` ${w.roman} yaad dila dunga.` : ""}`,
    `सेव हो गया।${w ? ` ${w.deva} याद दिला दूँगा।` : ""}`,
    `Saved.${w ? ` I'll remind you ${w.en}.` : ""}`,
    `सेव झालं.${w ? ` ${w.mr} आठवण करून देईन.` : ""}`,
  );
}

// ---------------------------------------------------------------------------
// Recap, summary, follow-ups (spoken from the home screen)
// ---------------------------------------------------------------------------

const capWords = (s: string, n: number) => {
  const w = s.split(/\s+/);
  return w.length <= n ? s : w.slice(0, n).join(" ") + ".";
};

/** Recap of at most 45 words: who decides, main objection, what was promised, when to return. */
export function recapLine(l: Lead): Line {
  const who = join(l.contact, l.role);
  const w = whenLine(l);
  const obj = l.objections[0];
  const promise = l.promises[0];
  const asked = l.askedFor[0];
  const r = [
    `${l.shop ?? "Yeh lead"}${who ? `: ${who}` : ""}.`,
    l.decisionMaker && `${l.decisionMaker}.`,
    obj && `Objection: ${obj}.`,
    asked && obj !== `Wants it in ${asked}` && `Chahiye: ${asked}.`,
    promise && `Aapne promise kiya: ${promise}.`,
    w && `Follow-up ${w.roman}.`,
    l.phone && `Number ${groupDigits(l.phone)}.`,
  ];
  const d = [
    `${l.shop ?? "यह लीड"}${who ? `: ${who}` : ""}।`,
    l.decisionMaker && `${l.decisionMaker}।`,
    obj && `ऑब्जेक्शन: ${obj}।`,
    asked && `चाहिए: ${asked}।`,
    promise && `आपने वादा किया: ${promise}।`,
    w && `फॉलो-अप ${w.deva}।`,
  ];
  const e = [
    `${l.shop ?? "This lead"}${who ? `: ${who}` : ""}.`,
    l.decisionMaker && `${l.decisionMaker}.`,
    obj && `Main objection: ${obj}.`,
    asked && `Asked for: ${asked}.`,
    promise && `You promised: ${promise}.`,
    w && `Follow-up ${w.en}.`,
  ];
  const fin = (xs: Array<string | false | null | undefined>) => capWords(xs.filter(Boolean).join(" "), 45);
  return say(fin(r), fin(d), fin(e));
}

export function summaryLine(leads: Lead[]): Line {
  const today = localToday();
  const todays = leads.filter((l) => l.updatedAt.slice(0, 10) === today || l.createdAt.slice(0, 10) === today);
  const count = (s: Status) => todays.filter((l) => l.status === s).length;
  const due = leads.filter((l) => l.followUp.date === today).length;
  const hotNames = todays.filter((l) => l.status === "hot").map((l) => l.shop).filter(Boolean).slice(0, 3).join(", ");
  if (!todays.length && !due)
    return say("Aaj abhi tak koi visit nahi bola.", "आज अभी तक कोई विज़िट नहीं बोला।", "No visits recorded today yet.", "आज अजून एकही भेट नोंदवली नाही.");
  return say(
    `Aaj ${todays.length} visit. ${count("hot")} hot, ${count("warm")} warm, ${count("cold")} cold.${hotNames ? ` Hot: ${hotNames}.` : ""} Aaj ke follow-up: ${due}.`,
    `आज ${todays.length} विज़िट। ${count("hot")} हॉट, ${count("warm")} वार्म, ${count("cold")} कोल्ड।${hotNames ? ` हॉट: ${hotNames}।` : ""} आज के फॉलो-अप: ${due}।`,
    `${todays.length} visits today. ${count("hot")} hot, ${count("warm")} warm, ${count("cold")} cold.${hotNames ? ` Hot: ${hotNames}.` : ""} Follow-ups due today: ${due}.`,
  );
}

export const byFollowUp = (a: Lead, b: Lead) =>
  `${a.followUp.date ?? "9999"}T${a.followUp.time ?? "23:59"}`.localeCompare(`${b.followUp.date ?? "9999"}T${b.followUp.time ?? "23:59"}`) ||
  (a.status === "hot" ? -1 : b.status === "hot" ? 1 : 0);

export function upcoming(leads: Lead[]): Lead[] {
  const today = localToday();
  return leads.filter((l) => l.followUp.date && l.followUp.date >= today && l.status !== "cold").sort(byFollowUp);
}

export function followupsLine(leads: Lead[]): Line {
  const list = upcoming(leads).slice(0, 3);
  if (!list.length) return say("Koi follow-up baaki nahi hai.", "कोई फॉलो-अप बाकी नहीं है।", "No follow-ups pending.", "कोणताही फॉलो-अप बाकी नाही.");
  const items = list.map((l) => ({ shop: l.shop ?? "Lead", w: whenLine(l)! }));
  return say(
    `Pehle ${items.map((i) => `${i.shop}, ${i.w.roman}`).join(". Phir ")}.`,
    `पहले ${items.map((i) => `${i.shop}, ${i.w.deva}`).join("। फिर ")}।`,
    `First ${items.map((i) => `${i.shop}, ${i.w.en}`).join(". Then ")}.`,
  );
}

export const notFoundLine = (q: string) =>
  say(`"${q}" naam ki koi lead nahi mili.`, `"${q}" नाम की कोई लीड नहीं मिली।`, `I couldn't find a lead called "${q}".`, `"${q}" नावाची लीड सापडली नाही.`);
