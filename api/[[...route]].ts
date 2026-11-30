// Vercel entry for the live link: the same Hono API as the Docker build, as one serverless function.
import { handle } from "@hono/node-server/vercel";
import { app } from "../server/app.js";

export const config = { api: { bodyParser: false }, maxDuration: 30 };

export default handle(app);
