import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { readFileSync, existsSync } from "node:fs";
import { app as api } from "./app.js";

// Load .env when present (local dev). In Docker, compose passes the variables instead.
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const root = new Hono();
root.route("/", api);
root.use("/*", serveStatic({ root: "./dist" }));
// Single-page app: every other path gets the app shell.
root.get("*", serveStatic({ path: "./dist/index.html" }));

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: root.fetch, port, hostname: "0.0.0.0" }, () => {
  const has = (k: string) => (process.env[k] && !process.env[k]!.startsWith("your-") ? "set" : "key not set");
  console.log(`PichliBaat running on http://localhost:${port}`);
  console.log(`  Speech-to-text  ElevenLabs: ${has("ELEVENLABS_API_KEY")} | Groq Whisper: ${has("GROQ_API_KEY")} | always: browser speech recognition`);
  console.log(`  Lead card       Groq: ${has("GROQ_API_KEY")} | Gemini: ${has("GEMINI_API_KEY")} | always: rule-based parser`);
});
