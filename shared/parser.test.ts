import { parseNote, parseReply, parseCommand, nameScore, findTime } from "./parser.js";

const today = "2026-11-30"; // Monday
const cases = [
  "शर्मा कैफे से अभी निकला। राहुल भाई owner है। Interested है लेकिन menu मराठी में चाहिए। Price थोड़ा ज्यादा लगा। Partner से पूछ के बताएंगे। Thursday 4:00 बजे के बाद आना है demo दिखाना है। Number है 9822045617।",
  "Sharma Cafe, Rahul bhai, interested hai but menu Marathi mein chahiye, Thursday chaar baje ke baad aana.",
  "Gupta general store, Suresh ji ne bola abhi nahi chahiye, mehenga hai. Not interested.",
  "Patil medical, Dr Joshi se mila, samples dene hai, kal subah 11 baje aana, number 98765 43210",
  "Hotel Sai Krupa, manager se baat hui, malik se puchna padega, quotation bhejna hai, parso shaam saade paanch baje",
  "Annapurna Bhojnalay madhe gelo, Sunil dada barobar bolalo, menu marathi madhe pahije, udya sandhyakali paach vajta ya",
];
for (const c of cases) {
  console.log("\n>>", c);
  console.log(JSON.stringify(parseNote(c, today), null, 1));
}
const { card } = parseNote(cases[1], today);
for (const r of ["haan sahi hai", "nahi, Friday", "nahi paanch baje", "number hai 98220 45617", "status hot hai", "नहीं, शुक्रवार", "ok"]) {
  console.log(r, "=>", JSON.stringify(parseReply(r, card, today)));
}
console.log(JSON.stringify(parseReply("Sharma Cafe", card, today, "shop")));
console.log(JSON.stringify(parseReply("nahi mila", card, today, "phone")));
for (const c of ["Sharma Café ke baare mein batao", "aaj ka summary", "शर्मा कैफे के बारे में बताओ", "pehle kisko jaana hai", "Gupta Stores", "tell me about patil medical"]) console.log(c, "=>", JSON.stringify(parseCommand(c)));
console.log(nameScore("sharma cafe", "शर्मा कैफे"), nameScore("sharma", "Sharma Cafe"), nameScore("verma", "Sharma Cafe"));
console.log(findTime("sadhe chaar baje"), findTime("4 pm"), findTime("subah 10 baje"));
