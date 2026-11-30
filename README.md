# PichliBaat (पिछली बात)

**A voice-first memory for India's field salespeople.** After each shop visit, speak a 20-second note in Hinglish, Hindi, Marathi or English. PichliBaat turns it into a lead card, reads it back so you can fix it by voice, and plays a short recap before you go back.

Built for **Build for Bharat, Round 2** · Theme: *Livelihoods and small business*

---

## Run it (one command, no keys)

```bash
git clone https://github.com/JainamOswal18/WisprFlow-Hackathon-2026.git
cd WisprFlow-Hackathon-2026
docker compose up
```

Open **http://localhost:3000** in Chrome.

- No `.env` and no API keys are needed. The main screen loads, and **Settings** shows `key not set` for each cloud provider.
- Without keys, PichliBaat uses the browser's own speech recognition and voice, and a built-in parser for Hinglish, Hindi and Marathi.
- **No mic?** Tap **Play the demo visit**. It plays a recorded Hinglish note and runs the whole loop. You can answer by voice, by tapping, or by typing.

### Optional keys (better accuracy)

Copy `.env.example` to `.env` and fill in any of these, then run `docker compose up --build`:

| Variable | What it improves | Without it |
| --- | --- | --- |
| `ELEVENLABS_API_KEY` | Speech-to-text with ElevenLabs Scribe v2, which handles Hindi-English code-switching; optional cloud voice for replies | Browser speech recognition and the phone's voice |
| `GROQ_API_KEY` | Lead-card extraction in about 1 second (`openai/gpt-oss-120b`), and Whisper as a backup speech-to-text | Built-in rule-based parser |
| `GEMINI_API_KEY` | Backup lead-card extraction (`gemini-3.6-flash`) | Built-in rule-based parser |

## The voice loop

1. **Speak the note.** Tap the red mic: *"Sharma Cafe se abhi nikla. Rahul bhai owner hai. Interested hai lekin menu Marathi mein chahiye. Thursday 4 baje ke baad aana hai."* A live waveform shows it is listening. Recording stops on its own when you go quiet.
2. **Lead card.** Shop, contact and role, who decides, status, objections, what they asked for, what you promised, follow-up resolved to a real date, and phone. Anything you didn't say stays blank. PichliBaat never guesses.
3. **Read-back.** *"Sharma Cafe, Rahul bhai. Interested hai, menu in Marathi. Follow-up Guruvaar, 3 December shaam 4 baje ke baad. Sahi hai?"*
4. **Correct by voice.** Say *"haan"*, or fix one thing: *"nahi, Friday"*. Only that field changes, is highlighted, and is read again.
5. **Fill the gaps.** Missing fields are asked one at a time: *"Kab aana hai?"* (with Kal / Parso / Is hafte buttons), *"Phone number mila?"*. Digits are read back in groups of three before saving.
6. **Ask before you go back.** On the home screen, tap the small mic:
   - *"Sharma Cafe ke baare mein batao"*: a spoken recap of at most 45 words.
   - *"Aaj ka summary"*: today's visits by hot, warm and cold, plus follow-ups due.
   - *"Pehle kisko jaana hai?"*: your next follow-ups, in time order.

Every voice step also works by tapping or typing.

## How it handles real conditions

| Situation | What PichliBaat does |
| --- | --- |
| Noisy market | Measures background noise and shows a yellow **Bahut shor hai** banner. Names, numbers and dates are always read back. |
| Hinglish or Marathi mixed with English | Scribe v2 detects the language per request. The parser understands Devanagari and Roman script (गुरुवार / guruvaar / Thursday, चार बजे / chaar baje / 4 pm, उद्या / kal). |
| Wrong name | Say *"nahi, Sharma Cafe"* or tap the line to edit it. The fix is stored in a **personal dictionary** and applied to later notes. |
| Vague date (*"baad mein aana"*) | Asks *"'Baad mein' kab?"* with Kal / Parso / Is hafte buttons. |
| Silence for 8 seconds | Repeats the question once, then waits with the mic button visible. |
| Cloud speech fails | The server retries, then tries Groq Whisper. On desktop the browser recogniser also runs in parallel, so its transcript is used if both cloud services fail. |
| LLM slow or down | Each LLM call has a time budget (Groq first, then Gemini). After that, the rule-based parser fills the card. The card always arrives. |
| No internet | The recorded note is saved on the phone and processed when the connection is back. |
| Mic blocked or unsupported browser | A plain message, a typing box, and the demo. |
| Same shop visited again | The card is merged into the existing lead and the visit count goes up. |

## Architecture

```
 Browser (React + Vite, mobile-first)                 API (Hono on Node, same container)
 ──────────────────────────────────                   ─────────────────────────────────
 Mic ─► MediaRecorder + level meter ──audio──►  POST /api/transcribe ─► ElevenLabs Scribe v2
   │      (auto-stop on silence)                                      └► Groq Whisper (fallback)
   └► Browser SpeechRecognition                    POST /api/extract ──► Groq gpt-oss-120b
        (live captions + backup, or the                                  └► Gemini (fallback)
         only engine when no key is set)                                  └► rule parser (always)
                                                   POST /api/speak ────► ElevenLabs voice (optional)
 Lead cards + dictionary ─► IndexedDB (on the phone)  GET /api/config ──► which keys are set
 Spoken replies ─► speechSynthesis (hi-IN / mr-IN / en-IN)
```

- **`shared/parser.ts`**: the key-free brain. Rule-based extraction for Hinglish, Devanagari Hindi and Marathi: shop names, honorific-based contact names (*Rahul bhai*, *Sunil dada*), decision-makers, objections, weekdays and relative days, Hindi/Marathi number words for times (*saade paanch baje*), and phone numbers. It also parses read-back replies (*"nahi, Friday"*) and home-screen commands. The server and the browser share it, so cards still work offline.
- **`server/`**: provider clients with timeouts and bounded retries. Each card from an LLM is merged with the rule card. Rules win on dates and digits, and a phone number the LLM reports that isn't in the transcript is dropped.
- **`src/Visit.tsx`**: the conversation runner. Each step is a voice question that a tap or typed answer can also answer.
- **Storage**: lead cards stay on the device (IndexedDB). Audio is discarded once it is written down. Keys only come from environment variables.

## Develop

```bash
npm install
npm run dev        # API on :3000, Vite on :5173 (proxying /api)
npm test           # parser checks on sample Hinglish / Hindi / Marathi notes
npm run build && npm start
```

The mic works on `localhost` or over HTTPS. Use Chrome (desktop or Android) for the key-free speech path.

## Project structure

```
shared/   parser.ts (rule-based extraction, replies, commands), types.ts
server/   app.ts (routes, merge), providers.ts (ElevenLabs, Groq, Gemini), node.ts (static + API)
src/      App.tsx (home, ask, lead, settings), Visit.tsx (voice loop), components.tsx, styles.css
src/lib/  audio.ts (recorder + VAD), speech.ts (browser STT/TTS), voice.ts (engine switch),
          lines.ts (everything PichliBaat says, in Hinglish / Hindi / Marathi / English), store.ts
api/      Vercel entry for the live link (same Hono app)
```
