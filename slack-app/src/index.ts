import { readConfig } from "./config.ts";
import { handleSlack } from "./handlers.ts";
import { slackCall } from "./slack.ts";
import { Store } from "./store.ts";

type Env = Record<string, string | undefined>;
type Context = { waitUntil(work: Promise<unknown>): void };

/** Kept between requests, so its Google token is reused. */
let store: Store | undefined;

export default {
  async fetch(request: Request, env: Env, context: Context): Promise<Response> {
    const { config, missing } = readConfig(env);
    const route = `${request.method} ${new URL(request.url).pathname}`;
    if (route === "GET /health") return Response.json({ ok: missing.length === 0, missing });
    if (route !== "POST /slack/command" && route !== "POST /slack/interact") return new Response("Not found", { status: 404 });
    if (!config) return new Response("Not set up", { status: 503 });
    store ??= new Store(config.google, fetch);
    return handleSlack(request, {
      config,
      store,
      slack: (method, body) => slackCall(config.botToken, method, body),
      now: () => new Date(),
      later: (work) => context.waitUntil(work),
    });
  },
};
