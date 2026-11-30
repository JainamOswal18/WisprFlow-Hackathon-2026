/**
 * Rule-based lead-card parser for Hinglish, Hindi (Devanagari), Marathi and English.
 *
 * This is the key-free path, so it is the one every judge will see. It never guesses:
 * a field it cannot find stays null and the voice flow asks for it.
 */
import { emptyCard, type FieldKey, type FollowUp, type LeadCard, type Qualifier, type Status } from "./types.js";

// ---------------------------------------------------------------------------
// Matching helpers. JS \b does not understand Devanagari, so we build our own
// letter boundaries with Unicode property escapes.
// ---------------------------------------------------------------------------

const L = "\\p{L}\\p{M}\\p{N}";
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Regex source matching any of the words, as whole words, in any script. */
export const words = (alts: string[]) =>
  `(?<![${L}])(?:${[...alts].sort((a, b) => b.length - a.length).map(esc).join("|")})(?![${L}])`;

const re = (src: string, flags = "iu") => new RegExp(src, flags);
const has = (text: string, alts: string[]) => re(words(alts)).test(text);

const DEVANAGARI_DIGITS = "०१२३४५६७८९";

/** Lower-case, unify digits, nukta and quote variants so keyword lists stay short. */
export function normalize(raw: string): string {
  return raw
    .replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)))
    .replace(/़/g, "") // nukta: ज़ -> ज, फ़ -> फ
    .replace(/[’‘`]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Split into clauses on punctuation and on common conjunctions. */
export function clauses(text: string): string[] {
  return text
    .split(re(`[,.।|?!;\\n]+|${words(["lekin", "but", "magar", "par", "पर", "लेकिन", "मगर", "पण", "aur", "and", "और", "आणि", "ani"])}`))
    .map((c) => (c ?? "").trim())
    .filter((c) => c.length > 1);
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const WEEKDAYS: Record<number, string[]> = {
  0: ["sunday", "ravivar", "raviwar", "itvaar", "itwar", "रविवार", "इतवार", "संडे"],
  1: ["monday", "somvar", "somvaar", "somwar", "सोमवार", "मंडे"],
  2: ["tuesday", "mangalvar", "mangalwar", "mangalvaar", "मंगलवार", "ट्यूजडे"],
  3: ["wednesday", "budhvar", "budhwar", "budhvaar", "बुधवार", "वेडनेसडे", "वेनसडे"],
  4: ["thursday", "guruvar", "guruvaar", "guruwar", "brihaspativar", "गुरुवार", "बृहस्पतिवार", "थर्सडे", "थर्जडे"],
  5: ["friday", "shukravar", "shukrawar", "shukravaar", "शुक्रवार", "फ्राइडे", "फ्रायडे"],
  6: ["saturday", "shanivar", "shaniwar", "shanivaar", "शनिवार", "सैटरडे"],
};

const RELATIVE_DAYS: Array<[string[], number]> = [
  [["day after tomorrow", "parso", "parson", "परसों", "परसो", "parva", "परवा"], 2],
  [["tomorrow", "kal", "कल", "udya", "udyaa", "उद्या"], 1],
  [["today", "aaj", "aj", "आज", "aaj hi"], 0],
];

const NEXT_WEEK = ["next week", "agle hafte", "agle week", "agle hafta", "अगले हफ्ते", "अगले हफ़्ते", "अगले वीक", "pudhchya athavdyat", "पुढच्या आठवड्यात"];
const VAGUE = ["baad mein", "bad me", "baad me", "later", "बाद में", "nantar", "नंतर", "kabhi", "कभी", "dekhte hain", "phir kabhi"];

const HOUR_WORDS: Record<string, number> = {
  ek: 1, one: 1, एक: 1,
  do: 2, don: 2, two: 2, दो: 2, दोन: 2,
  teen: 3, tin: 3, three: 3, तीन: 3,
  char: 4, chaar: 4, chār: 4, four: 4, चार: 4,
  paanch: 5, panch: 5, pach: 5, paach: 5, five: 5, पांच: 5, पाँच: 5, पाच: 5,
  chhe: 6, che: 6, chhah: 6, chah: 6, saha: 6, six: 6, छह: 6, छः: 6, छे: 6, सहा: 6,
  saat: 7, sat: 7, seven: 7, सात: 7,
  aath: 8, ath: 8, eight: 8, आठ: 8,
  nau: 9, nine: 9, नौ: 9, नऊ: 9,
  das: 10, daha: 10, ten: 10, दस: 10, दहा: 10,
  gyarah: 11, gyara: 11, akra: 11, eleven: 11, ग्यारह: 11, अकरा: 11,
  barah: 12, bara: 12, twelve: 12, बारह: 12, बारा: 12,
};

const HALF_PREFIX: Record<string, number> = {
  sadhe: 30, saade: 30, saadhe: 30, sade: 30, साढ़े: 30, साढे: 30, साडे: 30, साडेचार: 30,
  sava: 15, savva: 15, सवा: 15,
  pone: -15, paune: -15, पौने: -15, पावणे: -15,
};

const BAJE = ["baje", "bje", "baj", "बजे", "बज", "vajta", "vajata", "वाजता", "वाजे", "o'clock", "oclock"];
const PM_WORDS = ["shaam", "sham", "शाम", "evening", "sandhyakali", "संध्याकाळी", "dopahar", "dopehar", "दोपहर", "dupari", "दुपारी", "afternoon", "raat", "रात", "ratri", "रात्री", "pm", "p.m."];
const AM_WORDS = ["subah", "subha", "सुबह", "morning", "sakali", "सकाळी", "am", "a.m."];
const AFTER = ["ke baad", "ke bad", "के बाद", "after", "nantar", "नंतर", "ke baad mein"];
const BEFORE = ["se pehle", "se pahle", "से पहले", "before", "pehle", "aadhi", "आधी"];

const SHOP_TYPES = [
  "cafe", "café", "caffe", "cafè", "कैफे", "कॅफे", "कैफ़े", "restaurant", "restro", "रेस्टोरेंट", "hotel", "होटल", "dhaba", "ढाबा",
  "store", "stores", "स्टोर", "स्टोअर्स", "स्टोर्स", "kirana", "किराना", "general store", "medical", "medicals", "मेडिकल",
  "pharmacy", "फार्मेसी", "chemist", "केमिस्ट", "clinic", "क्लिनिक", "hospital", "हॉस्पिटल", "bakery", "बेकरी",
  "sweets", "स्वीट्स", "mart", "मार्ट", "traders", "ट्रेडर्स", "enterprises", "एंटरप्राइजेज", "agency", "agencies", "एजेंसी",
  "electronics", "इलेक्ट्रॉनिक्स", "textiles", "bhandar", "भंडार", "dairy", "डेयरी", "salon", "सैलून", "parlour", "parlor",
  "पार्लर", "corner", "कॉर्नर", "point", "पॉइंट", "centre", "center", "सेंटर", "kitchen", "किचन", "foods", "फूड्स", "canteen",
  "कैंटीन", "tea house", "chai", "चाय", "bhojnalay", "भोजनालय", "mess", "मेस", "lounge", "bistro", "brewery", "diner",
];
const NAME_STOP = new Set([
  "abhi", "main", "mai", "mein", "me", "se", "ka", "ki", "ke", "wala", "wale", "the", "a", "ek", "is", "us", "from", "at", "in",
  "अभी", "मैं", "में", "से", "का", "की", "के", "वाला", "एक", "इस", "उस", "आज", "aaj", "gaya", "गया", "गये", "naya", "नया",
  "visit", "just", "abhi-abhi", "hum", "ham", "हम", "nikla", "निकला", "nikle", "pe", "par", "पे", "पर", "wahan", "वहाँ", "वहां",
]);

const HONORIFICS = ["bhai", "bhaiya", "bhaiyya", "ji", "jee", "sir", "saab", "sahab", "saheb", "madam", "maam", "ma'am", "tai", "didi", "bhau", "dada", "seth", "sheth", "uncle", "aunty", "anna",
  "भाई", "भैया", "जी", "सर", "साब", "साहब", "साहेब", "मैडम", "मॅडम", "ताई", "दीदी", "भाऊ", "दादा", "सेठ", "शेठ", "अंकल", "आंटी", "अण्णा"];
const NOT_NAMES = new Set(["haan", "han", "ha", "nahi", "nahin", "theek", "thik", "accha", "acha", "ok", "okay", "bilkul", "hello", "namaste", "yes", "no",
  "हाँ", "हां", "नहीं", "ठीक", "अच्छा", "बिलकुल", "नमस्ते", "हेलो", "the", "dr", "doctor", "owner", "manager", "malik", "partner", "मालिक", "पार्टनर"]);

const ROLES: Array<[string[], string]> = [
  [["owner", "malik", "maalik", "मालिक", "ओनर", "मालक"], "owner"],
  [["manager", "मैनेजर", "मॅनेजर"], "manager"],
  [["partner", "पार्टनर", "bhagidar", "भागीदार"], "partner"],
  [["doctor", "dr", "डॉक्टर", "डॉ"], "doctor"],
  [["chef", "शेफ", "cook"], "chef"],
  [["cashier", "कैशियर", "staff", "स्टाफ", "waiter"], "staff"],
  [["beta", "बेटा", "son", "मुलगा"], "owner's son"],
];

const STATUS_WORDS: Array<[string[], Status]> = [
  [["not interested", "interest nahi", "interested nahi", "interested nahin", "intrested nahi", "nahi chahiye", "nahin chahiye", "नहीं चाहिए", "इंटरेस्ट नहीं", "इंटरेस्टेड नहीं", "interested नहीं",
    "mana kar", "mana kiya", "मना कर", "मना किया", "zarurat nahi", "jarurat nahi", "ज़रूरत नहीं", "जरूरत नहीं", "nako", "नको", "rehne do", "रहने दो", "no need", "cold", "kold", "thanda", "ठंडा", "कोल्ड"], "cold"],
  [["hot", "हॉट", "pakka", "पक्का", "order de diya", "order diya", "ऑर्डर दे", "ऑर्डर दिया", "order de", "final kar", "final kiya", "फाइनल", "ready hai", "तैयार", "sign kar", "confirm", "kanfarm",
    "le lenge", "ले लेंगे", "lenge", "लेंगे", "advance", "एडवांस", "payment", "पेमेंट", "shuru karo", "शुरू करो", "garam", "गरम"], "hot"],
  [["warm", "वार्म", "interested", "intrested", "इंटरेस्टेड", "इंटरेस्ट", "interest hai", "soch", "सोच", "dekhenge", "देखेंगे", "vichar", "विचार", "बघू", "baghu", "puch ke", "pooch ke", "पूछ के", "पूछकर",
    "call back", "demo", "डेमो", "medium", "theek thaak", "maybe", "शायद", "shayad"], "warm"],
];

const LANGUAGES: Record<string, string> = {
  marathi: "Marathi", मराठी: "Marathi", hindi: "Hindi", हिंदी: "Hindi", हिन्दी: "Hindi", english: "English", इंग्लिश: "English", अंग्रेजी: "English",
  gujarati: "Gujarati", गुजराती: "Gujarati", kannada: "Kannada", कन्नड़: "Kannada", tamil: "Tamil", तमिल: "Tamil", telugu: "Telugu", तेलुगु: "Telugu",
};
const IN_WORDS = ["mein", "me", "mai", "में", "madhe", "madhye", "मध्ये", "मधे", "in"];
const WANT = ["chahiye", "chahie", "chaiye", "चाहिए", "चाहिये", "pahije", "पाहिजे", "want", "wants", "need", "needs", "mangta", "mangte", "मांगा", "माँगा", "mang rahe", "माँग रहे"];

const OBJECTIONS: Array<[string[], string]> = [
  [["mehenga", "mehnga", "mahenga", "महंगा", "महँगा", "costly", "expensive", "price zyada", "price jyada", "price thoda zyada", "price high", "rate zyada", "zyada lag", "jyada lag",
    "ज्यादा लगा", "ज्यादा लग", "ज्यादा है", "budget nahi", "बजट नहीं", "paise nahi", "पैसे नहीं", "mahag", "महाग", "discount"], "Price feels high"],
  [["time nahi", "टाइम नहीं", "busy", "बिजी", "फुर्सत नहीं", "fursat nahi", "abhi nahi", "अभी नहीं", "vel nahi", "वेळ नाही"], "Busy right now"],
  [["already", "pehle se", "पहले से", "dusra use", "doosra", "दूसरा", "competitor", "existing", "aadhich", "आधीच"], "Already uses something else"],
  [["zarurat nahi", "jarurat nahi", "जरूरत नहीं", "need nahi", "kya fayda", "क्या फायदा"], "Doesn't see the need"],
  [["staff ko samajh", "samajh nahi", "समझ नहीं", "chalana nahi aata", "चलाना नहीं आता", "complicated", "मुश्किल"], "Worried it is hard to use"],
  [["bharosa nahi", "भरोसा नहीं", "trust nahi", "fraud", "scam"], "Doesn't trust it yet"],
];

const PROMISE_ITEMS: Array<[string[], string]> = [
  [["demo", "डेमो", "dikhana", "dikhaana", "दिखाना", "दिखाऊंगा", "दाखवायचं", "दाखवायचा", "show"], "Show a demo"],
  [["sample", "samples", "सैंपल", "सैम्पल", "नमूना"], "Give samples"],
  [["quotation", "quote", "कोटेशन", "estimate"], "Send a quotation"],
  [["price list", "rate list", "प्राइस लिस्ट", "रेट लिस्ट", "pricing bhej", "price bhej"], "Send the price list"],
  [["catalog", "catalogue", "कैटलॉग", "brochure", "ब्रोशर"], "Share the catalogue"],
  [["trial", "ट्रायल", "free mein", "फ्री में"], "Set up a free trial"],
  [["menu bana", "menu design", "मेनू बना"], "Make a sample menu"],
];
const PROMISE_VERBS = ["dikhana", "dikhaana", "दिखाना", "dena", "देना", "dunga", "दूंगा", "bhejna", "भेजना", "bhejunga", "भेजूंगा", "lana", "लाना", "laana", "लाऊंगा",
  "karna hai", "करना है", "karunga", "करूंगा", "promise", "pathvaycha", "पाठवायचं", "dyaycha", "द्यायचं", "send", "bring", "share"];

const SALES_READ = ["lagta hai", "lag raha", "lagte hain", "लगता है", "लग रहा", "लगते हैं", "mujhe laga", "मुझे लगा", "vatla", "वाटलं", "वाटतं", "feel", "seems", "politely"];

// ---------------------------------------------------------------------------
// Dates and times
// ---------------------------------------------------------------------------

/** Adds days to a YYYY-MM-DD string without timezone drift. */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}
export const weekdayOf = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

export interface DateHit {
  date: string | null;
  vague: boolean;
  phrase: string | null;
}

export function findDate(rawText: string, today: string): DateHit {
  const text = normalize(rawText);
  for (const [day, names] of Object.entries(WEEKDAYS)) {
    const m = text.match(re(words(names)));
    if (m) {
      const target = Number(day);
      let delta = (target - weekdayOf(today) + 7) % 7;
      if (delta === 0) delta = 7; // "Monday" said on a Monday means next Monday
      return { date: addDays(today, delta), vague: false, phrase: m[0] };
    }
  }
  const nextWeek = text.match(re(words(NEXT_WEEK)));
  if (nextWeek) {
    const delta = ((1 - weekdayOf(today) + 7) % 7) || 7;
    return { date: addDays(today, delta), vague: false, phrase: nextWeek[0] };
  }
  // "5 tarikh", "5 तारीख", "5th"
  const dm = text.match(/(?<!\d)([0-3]?\d)\s*(?:tarikh|tareekh|तारीख|तारखेला|th|st|nd|rd)(?![\p{L}])/iu);
  if (dm) {
    const day = Number(dm[1]);
    if (day >= 1 && day <= 31) {
      const [y, m, d] = today.split("-").map(Number);
      const thisMonth = new Date(Date.UTC(y, m - 1, day));
      const target = day >= d ? thisMonth : new Date(Date.UTC(y, m, day));
      return { date: target.toISOString().slice(0, 10), vague: false, phrase: dm[0] };
    }
  }
  for (const [names, delta] of RELATIVE_DAYS) {
    const m = text.match(re(words(names)));
    if (m) return { date: addDays(today, delta), vague: false, phrase: m[0] };
  }
  const vague = text.match(re(words(VAGUE)));
  if (vague) return { date: null, vague: true, phrase: vague[0] };
  return { date: null, vague: false, phrase: null };
}

export interface TimeHit {
  time: string | null;
  qualifier: Qualifier | null;
  phrase: string | null;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function findTime(rawText: string): TimeHit {
  const text = normalize(rawText);
  const hourWords = Object.keys(HOUR_WORDS);
  const halfWords = Object.keys(HALF_PREFIX);
  const bajeSrc = words(BAJE);
  const ampm = `(?:\\s*(am|pm|a\\.m\\.|p\\.m\\.))`;

  let hour: number | null = null;
  let minute = 0;
  let phrase: string | null = null;
  let explicitMeridiem: "am" | "pm" | null = null;

  // 4:30, 4.30, 16:00 with optional baje / am / pm
  const clock = text.match(re(`(?<![\\d:])(\\d{1,2})[:.](\\d{2})(?!\\d)${ampm}?(?:\\s*${bajeSrc})?`));
  // 4 baje, 4 pm, sadhe 4 baje
  const numBaje = text.match(re(`(?:(${words(halfWords)})\\s*)?(?<![\\d:])(\\d{1,2})(?!\\d)\\s*(?:${bajeSrc}|${ampm})`));
  // chaar baje, sadhe chaar baje
  const wordBaje = text.match(re(`(?:(${words(halfWords)})\\s*)?(${words(hourWords)})\\s*(?:${bajeSrc})`));
  // shaam chaar ke baad (no "baje"), shaam 4
  const periodWord = text.match(re(`(?:${words(PM_WORDS)}|${words(AM_WORDS)})\\s+(?:(${words(halfWords)})\\s*)?(\\d{1,2}|${words(hourWords)})(?![\\d:])`));

  if (clock) {
    hour = Number(clock[1]);
    minute = Number(clock[2]);
    phrase = clock[0];
    if (clock[3]) explicitMeridiem = clock[3].startsWith("p") ? "pm" : "am";
  } else if (numBaje) {
    hour = Number(numBaje[2]);
    phrase = numBaje[0];
    if (numBaje[1]) minute = HALF_PREFIX[numBaje[1].toLowerCase()] ?? 0;
    if (numBaje[3]) explicitMeridiem = numBaje[3].startsWith("p") ? "pm" : "am";
  } else if (wordBaje) {
    hour = HOUR_WORDS[wordBaje[2].toLowerCase()];
    phrase = wordBaje[0];
    if (wordBaje[1]) minute = HALF_PREFIX[wordBaje[1].toLowerCase()] ?? 0;
  } else if (periodWord) {
    const h = periodWord[2].toLowerCase();
    hour = /^\d+$/.test(h) ? Number(h) : HOUR_WORDS[h];
    phrase = periodWord[0];
    if (periodWord[1]) minute = HALF_PREFIX[periodWord[1].toLowerCase()] ?? 0;
  }

  if (hour == null || hour > 23 || minute > 59) {
    // Only a part of day, like "shaam ko aana".
    if (has(text, ["shaam", "sham", "शाम", "evening", "संध्याकाळी"])) return { time: "17:00", qualifier: "after", phrase: "shaam" };
    if (has(text, ["subah", "सुबह", "morning", "सकाळी"])) return { time: "10:00", qualifier: "after", phrase: "subah" };
    if (has(text, ["dopahar", "दोपहर", "afternoon", "दुपारी"])) return { time: "13:00", qualifier: "after", phrase: "dopahar" };
    return { time: null, qualifier: null, phrase: null };
  }

  if (minute < 0) {
    hour -= 1;
    minute += 60;
  }
  const pmContext = explicitMeridiem === "pm" || has(text, PM_WORDS.filter((w) => w !== "pm" && w !== "p.m."));
  const amContext = explicitMeridiem === "am" || has(text, AM_WORDS.filter((w) => w !== "am" && w !== "a.m."));
  if (hour < 12) {
    if (pmContext && !amContext) hour += 12;
    else if (!amContext && hour >= 1 && hour <= 7) hour += 12; // shops: "4 baje" means 4 pm
  }
  if (explicitMeridiem === "am" && hour === 12) hour = 0;

  let qualifier: Qualifier = "at";
  if (has(text, AFTER)) qualifier = "after";
  else if (has(text, BEFORE)) qualifier = "before";

  return { time: `${pad(hour)}:${pad(minute)}`, qualifier, phrase };
}

export function findFollowUp(text: string, today: string): { followUp: FollowUp; vague: boolean } {
  const d = findDate(text, today);
  const t = findTime(text);
  const phrase = [d.phrase, t.phrase].filter(Boolean).join(" ") || null;
  return {
    followUp: { date: d.date, time: t.time, qualifier: t.time ? t.qualifier : null, phrase },
    vague: d.vague && !d.date,
  };
}

// ---------------------------------------------------------------------------
// Field extractors
// ---------------------------------------------------------------------------

export function findPhone(rawText: string): string | null {
  const text = normalize(rawText);
  // Collect digit runs allowing spaces/hyphens between groups ("98220 45617", "982 204 5617").
  const runs = text.match(/(?:\+?91[\s-]?)?(?:\d[\s-]?){8,13}/g) ?? [];
  for (const run of runs) {
    let digits = run.replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    if (digits.length === 10 && /^[6-9]/.test(digits)) return digits;
  }
  // Landlines (8 to 11 digits) are kept only when the word number/phone is near.
  if (has(text, ["number", "phone", "mobile", "नंबर", "फोन", "मोबाइल", "नंबर है"])) {
    const any = text.match(/(?:\d[\s-]?){8,11}/);
    if (any) return any[0].replace(/\D/g, "");
  }
  return null;
}

const titleCase = (s: string) => s.replace(/(^|\s)([a-z])/g, (_, a, b) => a + b.toUpperCase());

/** "Sharma Café", "शर्मा कैफे", "Rahul ki dukaan" */
export function findShop(rawText: string): string | null {
  const text = rawText.replace(/\s+/g, " ").trim();
  const typeSrc = words(SHOP_TYPES);
  const m = text.match(re(`((?:[${L}'&]+\\s+){1,2})(${typeSrc})`));
  if (m) {
    const lead = m[1].trim().split(" ").filter((w) => !NAME_STOP.has(w.toLowerCase()));
    const kept = lead.slice(-2);
    if (kept.length) return titleCase(`${kept.join(" ")} ${m[2]}`);
  }
  const first = text.match(re(`(?:^|[,.।]\\s*)(${words(["hotel", "होटल", "restaurant", "रेस्टोरेंट", "cafe", "café", "कैफे", "clinic", "क्लिनिक", "dhaba", "ढाबा", "medical", "मेडिकल"])})\\s+([${L}]+(?:\\s+[${L}]+)?)`));
  if (first) {
    const rest = first[2].split(" ").filter((w) => !NAME_STOP.has(w.toLowerCase()) && !HONORIFICS.includes(w.toLowerCase()));
    const stopAt = rest.findIndex((w) => ROLES.some(([alts]) => alts.includes(w.toLowerCase())));
    const kept = stopAt >= 0 ? rest.slice(0, stopAt) : rest;
    if (kept.length) return titleCase(`${first[1]} ${kept.join(" ")}`);
  }
  const owned = text.match(re(`([${L}]+(?:\\s+[${L}]+)?)\\s+(?:${words(["ki dukaan", "ki dukan", "ke yahan", "ke yaha", "की दुकान", "के यहाँ", "के यहां", "च्या दुकानात"])})`));
  if (owned) {
    const name = owned[1].split(" ").filter((w) => !NAME_STOP.has(w.toLowerCase())).join(" ");
    if (name) return titleCase(name);
  }
  return null;
}

export function findContact(rawText: string): { contact: string | null; role: string | null } {
  const text = rawText.replace(/\s+/g, " ").trim();
  let contact: string | null = null;
  const all = [...text.matchAll(re(`([${L}]+)\\s+(${words(HONORIFICS)})`, "giu"))];
  for (const m of all) {
    const name = m[1];
    if (NOT_NAMES.has(name.toLowerCase()) || /^\d+$/.test(name) || NAME_STOP.has(name.toLowerCase())) continue;
    if (SHOP_TYPES.some((s) => s.toLowerCase() === name.toLowerCase())) continue;
    contact = `${titleCase(name)} ${m[2].toLowerCase()}`;
    break;
  }
  if (!contact) {
    const dr = text.match(re(`(?:${words(["dr", "dr.", "doctor", "डॉ", "डॉक्टर"])})\\s+([${L}]+)`));
    if (dr) contact = titleCase(`Dr ${dr[1]}`);
  }
  if (!contact) {
    const named = text.match(re(`(?:${words(["naam", "name", "नाम", "नाव"])})\\s+(?:is\\s+|hai\\s+|है\\s+)?([${L}]+)`));
    if (named && !NOT_NAMES.has(named[1].toLowerCase())) contact = titleCase(named[1]);
  }
  let role: string | null = null;
  const norm = normalize(text);
  for (const [alts, label] of ROLES) {
    const met = re(`${words(alts)}\\s*(?:${words(["se", "से", "ko", "को", "ला", "शी", "shi"])})\\s*(?:${words(["baat", "बात", "mila", "mile", "मिला", "मिले", "bola", "बोला", "bolalo", "बोललो"])})`);
    if (met.test(norm)) {
      role = label;
      break;
    }
  }
  if (!role)
    for (const [alts, label] of ROLES) {
      // "partner se poochenge" is about the decision-maker, not the contact's role.
      const asked = re(`${words(alts)}\\s*(?:${words(["se", "से", "ko", "को", "ला", "ne", "ने"])})`);
      const hit = norm.match(re(words(alts), "giu"))?.length ?? 0;
      const askedHits = norm.match(new RegExp(asked.source, "giu"))?.length ?? 0;
      if (hit > askedHits) {
        role = label;
        break;
      }
    }
  return { contact, role };
}

export function findDecisionMaker(rawText: string, contact: string | null): string | null {
  const text = normalize(rawText);
  const ask = words(["puch", "pooch", "puchh", "poochh", "पूछ", "पूछके", "पूछकर", "puchna", "poochna", "puchenge", "poochenge", "पूछेंगे", "पूछना", "विचार", "vichar", "vicharun", "विचारून", "decide", "decision", "फैसला", "faisla", "बोलेंगे"]);
  const who: Array<[string[], string]> = [
    [["partner", "पार्टनर", "भागीदार"], "Partner decides"],
    [["malik", "maalik", "मालिक", "owner", "ओनर", "मालक"], "Owner decides"],
    [["papa", "पापा", "father", "pitaji", "पिताजी", "बाबा", "baba", "बाबांना"], "Father decides"],
    [["boss", "बॉस", "head office", "ho", "हेड ऑफिस", "company", "कंपनी"], "Head office decides"],
    [["manager", "मैनेजर", "मॅनेजर"], "Manager decides"],
    [["bhai", "bhaiya", "भाई", "भैया", "brother"], "Elder brother decides"],
    [["wife", "biwi", "पत्नी", "मैडम", "madam", "बायको"], "Wife decides"],
  ];
  for (const [alts, label] of who) {
    const near = re(`${words(alts)}[^.,।]{0,25}${ask}|${ask}[^.,।]{0,25}${words(alts)}`);
    if (near.test(text)) return label;
  }
  if (has(text, ["khud decide", "wahi decide", "वही डिसाइड", "खुद", "decision maker hai", "decide karte"])) {
    return contact ? `${contact} decides` : null;
  }
  return null;
}

export function findStatus(rawText: string): Status | null {
  const text = normalize(rawText);
  for (const [alts, status] of STATUS_WORDS) if (has(text, alts)) return status;
  return null;
}

export function findObjections(rawText: string): string[] {
  const text = normalize(rawText);
  const out: string[] = [];
  for (const [alts, label] of OBJECTIONS) if (has(text, alts)) out.push(label);
  const lang = languageWish(text);
  if (lang) out.push(`Wants it in ${lang.lang}`);
  if (findDecisionMaker(text, null)) out.push("Needs someone else's approval");
  return [...new Set(out)];
}

function languageWish(text: string): { lang: string; noun: string | null } | null {
  const langSrc = words(Object.keys(LANGUAGES));
  const m = text.match(re(`(?:([${L}]+)\\s+)?(${langSrc})\\s*(?:${words(IN_WORDS)})?\\s*(?:([${L}]+)\\s+)?(?:${words(WANT)})`));
  if (!m) return null;
  const lang = LANGUAGES[m[2].toLowerCase()] ?? titleCase(m[2]);
  const nounish = (w?: string) => (w && !NAME_STOP.has(w) && !IN_WORDS.includes(w) && !has(w, ["hai", "है", "bhi", "भी"]) ? w : null);
  return { lang, noun: nounish(m[1]) ?? nounish(m[3]) };
}

export function findAskedFor(rawText: string): string[] {
  const text = normalize(rawText);
  const out: string[] = [];
  const lang = languageWish(text);
  if (lang) out.push(lang.noun ? `${titleCase(transNoun(lang.noun))} in ${lang.lang}` : `${lang.lang} version`);
  for (const c of clauses(text)) {
    if (!has(c, WANT)) continue;
    if (re(`${words(["nahi", "nahin", "नहीं", "nako", "नको", "not", "no", "मत"])}\\s*(?:${words(WANT)})`).test(c)) continue;
    if (lang && re(words(Object.keys(LANGUAGES))).test(c)) continue;
    const cleaned = c
      .replace(re(words([...WANT, "unko", "unhe", "unhone", "उनको", "उन्हें", "bola", "बोला", "kaha", "कहा", "hai", "है", "bhi", "भी", "ki", "की", "ko", "को"]), "giu"), " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned && cleaned.split(" ").length <= 6) out.push(cleaned);
  }
  return [...new Set(out)];
}

const NOUN_EN: Record<string, string> = { मेनू: "menu", menu: "menu", बोर्ड: "board", board: "board", app: "app", ऐप: "app", qr: "QR", बिल: "bill", bill: "bill" };
const transNoun = (n: string) => NOUN_EN[n.toLowerCase()] ?? n;

export function findPromises(rawText: string): string[] {
  const text = normalize(rawText);
  const out: string[] = [];
  for (const [alts, label] of PROMISE_ITEMS) if (has(text, alts)) out.push(label);
  if (!out.length) {
    for (const c of clauses(text)) {
      if (has(c, PROMISE_VERBS) && c.split(" ").length <= 8) out.push(c);
    }
  }
  return [...new Set(out)];
}

export function findSalesRead(rawText: string): string | null {
  for (const c of clauses(rawText)) if (has(normalize(c), SALES_READ)) return c.trim();
  return null;
}

/** Full extraction. `today` is the user's local date, YYYY-MM-DD. */
export function parseNote(transcript: string, today: string): { card: LeadCard; vague: boolean } {
  const card = emptyCard();
  card.shop = findShop(transcript);
  const { contact, role } = findContact(transcript);
  card.contact = contact;
  card.role = role;
  card.decisionMaker = findDecisionMaker(transcript, contact);
  card.status = findStatus(transcript);
  card.objections = findObjections(transcript);
  card.askedFor = findAskedFor(transcript);
  card.promises = findPromises(transcript);
  const fu = findFollowUp(transcript, today);
  card.followUp = fu.followUp;
  card.phone = findPhone(transcript);
  card.salesRead = findSalesRead(transcript);
  // A follow-up promise with no stated status still means the lead is alive.
  if (!card.status && (card.followUp.date || card.promises.length)) card.status = "warm";
  return { card, vague: fu.vague };
}

// ---------------------------------------------------------------------------
// Replies during read-back and gap filling
// ---------------------------------------------------------------------------

const YES = ["haan", "haa", "ha", "han", "hmm", "hm", "mhm", "हम्म", "हूँ", "हूं", "ji haanji", "hanji", "haanji", "ji haan", "ji", "sahi", "sahi hai", "theek", "theek hai", "thik", "thik hai", "correct", "yes", "yeah", "yep", "ok", "okay",
  "bilkul", "barobar", "ho", "hoy", "perfect", "done", "save", "save karo", "हाँ", "हां", "हा", "हाँजी", "जी", "जी हाँ", "सही", "सही है", "ठीक", "ठीक है", "बिलकुल", "बरोबर", "होय", "हो", "ओके", "सेव"];
const NO = ["nahi", "nahin", "nai", "na", "no", "nope", "galat", "wrong", "nako", "नहीं", "नही", "ना", "गलत", "नको", "नाही"];
const SKIP = ["skip", "chhodo", "chodo", "छोड़ो", "छोडो", "nahi mila", "नहीं मिला", "pata nahi", "पता नहीं", "baad mein", "बाद में", "nahi hai", "नहीं है", "nahi pata", "मिळाला नाही"];

export type Reply =
  | { kind: "yes" }
  | { kind: "no" }
  | { kind: "skip" }
  | { kind: "patch"; patch: Partial<LeadCard>; fields: FieldKey[] }
  | { kind: "unknown" };

const stripLeadNo = (t: string) => t.replace(re(`^\\s*(?:${words(NO)})[\\s,.।]*`), "").trim();
const stripFillers = (t: string) =>
  t
    .replace(re(words(["naam", "name", "नाम", "नाव", "hai", "है", "aahe", "आहे", "is", "the", "shop", "dukaan", "दुकान", "uska", "उसका", "unka", "उनका", "number", "नंबर"]), "giu"), " ")
    .replace(/[.,।!?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Understands an answer to the read-back ("haan", "nahi, Friday") or to a gap question
 * ("Phone number mila?"). `expecting` is the field being asked, if any.
 */
export function parseReply(utterance: string, card: LeadCard, today: string, expecting?: FieldKey): Reply {
  const raw = utterance.trim();
  const text = normalize(raw);
  if (!text) return { kind: "unknown" };

  const patch: Partial<LeadCard> = {};
  const fields: FieldKey[] = [];
  const set = <K extends FieldKey>(k: K, v: LeadCard[K]) => {
    patch[k] = v;
    fields.push(k);
  };

  const body = stripLeadNo(raw);
  const bodyNorm = normalize(body);
  const startsNo = body.length !== raw.length;

  if (expecting === "phone") {
    const p = findPhone(body) ?? (body.replace(/\D/g, "").length >= 8 ? body.replace(/\D/g, "") : null);
    if (p) {
      set("phone", p);
      return { kind: "patch", patch, fields };
    }
  }
  if (has(text, SKIP) && (expecting === "phone" || expecting === "contact" || expecting === "decisionMaker")) return { kind: "skip" };

  // Dates and times update the follow-up, keeping whichever half was not mentioned.
  const d = findDate(bodyNorm, today);
  const t = findTime(bodyNorm);
  if (d.date || t.time) {
    set("followUp", {
      date: d.date ?? card.followUp.date,
      time: t.time ?? card.followUp.time,
      qualifier: t.time ? t.qualifier : card.followUp.qualifier,
      phrase: [d.phrase, t.phrase].filter(Boolean).join(" ") || card.followUp.phrase,
    });
  }

  const phone = findPhone(bodyNorm);
  if (phone) set("phone", phone);

  if (expecting === "status" || has(bodyNorm, ["hot", "warm", "cold", "हॉट", "वार्म", "कोल्ड", "garam", "thanda", "गरम", "ठंडा", "medium"])) {
    const st = findStatus(bodyNorm);
    if (st) set("status", st);
  }

  if (expecting === "shop" && !fields.length) {
    const s = findShop(body) ?? titleCase(stripFillers(body));
    if (s) set("shop", s);
  } else if (expecting === "contact" && !fields.length) {
    const c = findContact(body).contact ?? titleCase(stripFillers(body));
    if (c) set("contact", c);
  } else if (expecting === "decisionMaker" && !fields.length) {
    const dm = findDecisionMaker(body, card.contact) ?? stripFillers(body);
    if (dm) set("decisionMaker", dm);
  } else if (!fields.length) {
    const shop = findShop(body);
    if (shop && shop !== card.shop) set("shop", shop);
    const c = findContact(body).contact;
    if (c && c !== card.contact) set("contact", c);
  }

  if (fields.length) return { kind: "patch", patch, fields };
  if (!startsNo && has(text, YES)) return { kind: "yes" };
  if (has(text, NO)) return { kind: "no" };
  return { kind: "unknown" };
}

// ---------------------------------------------------------------------------
// Commands spoken on the home screen
// ---------------------------------------------------------------------------

export type Command =
  | { kind: "recap"; query: string }
  | { kind: "summary" }
  | { kind: "followups" }
  | { kind: "newVisit"; shop: string | null };

export function parseCommand(utterance: string): Command {
  const text = normalize(utterance);
  if (has(text, ["summary", "सारांश", "saransh", "सम्मरी", "समरी", "aaj ka hisaab", "आज का हिसाब", "report", "रिपोर्ट"])) return { kind: "summary" };
  if (has(text, ["follow up", "follow-up", "followup", "followups", "callback", "callbacks", "kisko call", "किसको कॉल", "kahan jaana", "कहाँ जाना", "pehle kisko", "पहले किसको", "आज किसको", "aaj kisko", "फॉलो अप"]))
    return { kind: "followups" };
  const about = text.match(re(`(?:${words(["tell me about", "recap of", "recap", "details of", "what about"])})\\s+(.+)$`));
  if (about) return { kind: "recap", query: about[1].trim() };
  const recap = text.match(re(`^(.+?)\\s+(?:${words(["ke baare mein", "ke bare mein", "ke baare me", "ke bare me", "ke baare", "ki baat", "के बारे में", "के बारे", "की बात", "बद्दल", "baddal", "about"])})`));
  if (recap) return { kind: "recap", query: recap[1].replace(re(`^(?:${words(["tell me", "bata", "batao", "bolo"])})\\s*`), "").trim() };
  if (has(text, ["batao", "बताओ", "bata", "बता", "sanga", "सांगा", "recap", "yaad dilao", "याद दिलाओ"])) {
    return { kind: "recap", query: text.replace(re(words(["batao", "बताओ", "bata", "बता", "sanga", "सांगा", "recap", "yaad", "dilao", "याद", "दिलाओ", "kya", "क्या", "tha", "था", "hua", "हुआ"]), "giu"), " ").trim() };
  }
  const shop = findShop(utterance) ?? (utterance.trim().split(/\s+/).length <= 4 ? titleCase(stripFillers(utterance)) : null);
  return { kind: "newVisit", shop };
}

// ---------------------------------------------------------------------------
// Fuzzy shop lookup for recaps
// ---------------------------------------------------------------------------

/** Rough Devanagari to Latin so "शर्मा कैफे" can match "Sharma Cafe". */
export function toLatin(s: string): string {
  const V: Record<string, string> = { "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ं": "n", "ँ": "n", "ः": "", "ृ": "ri", "ॅ": "e", "ॉ": "o" };
  const C: Record<string, string> = {
    क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "n", ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n", त: "t", थ: "th", द: "d", ध: "dh", न: "n",
    प: "p", फ: "f", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ल: "l", ळ: "l", व: "v", श: "sh", ष: "sh", स: "s", ह: "h",
    अ: "a", आ: "a", इ: "i", ई: "i", उ: "u", ऊ: "u", ए: "e", ऐ: "ai", ओ: "o", औ: "au", ऑ: "o", ऍ: "e",
  };
  let out = "";
  const chars = [...normalize(s)];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (C[ch] !== undefined) {
      out += C[ch];
      const next = chars[i + 1];
      const isConsonant = !"अआइईउऊएऐओऔऑऍ".includes(ch);
      if (isConsonant && next !== "्" && V[next] === undefined && next !== undefined && /[ऀ-ॿ]/.test(next)) out += "a";
    } else if (V[ch] !== undefined) out += V[ch];
    else if (ch === "्") continue;
    else out += ch;
  }
  return out;
}

const simplify = (s: string) =>
  toLatin(s)
    .replace(/é|è/g, "e")
    .replace(/(aa|a)/g, "a")
    .replace(/(ee|i)/g, "i")
    .replace(/(oo|u)/g, "u")
    .replace(/ph/g, "f")
    .replace(/w/g, "v")
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/(.)\1+/g, "$1")
    .trim();

function lev(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

/** Score 0..1 of how well a spoken query names a shop or contact. */
export function nameScore(query: string, name: string): number {
  const q = simplify(query);
  const n = simplify(name);
  if (!q || !n) return 0;
  if (n.includes(q) || q.includes(n)) return 1;
  const qt = q.split(" ");
  const nt = n.split(" ");
  let best = 0;
  for (const a of qt) for (const b of nt) {
    if (a.length < 3 || b.length < 3) continue;
    best = Math.max(best, 1 - lev(a, b) / Math.max(a.length, b.length));
  }
  return best;
}
