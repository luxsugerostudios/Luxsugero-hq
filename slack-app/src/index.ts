import { readConfig, type Config } from "./config.ts";
import { handleSlack } from "./handlers.ts";
import { logFailure, type Deps } from "./send.ts";
import { slackCall } from "./slack.ts";
import { Store } from "./store.ts";
import { MORNING_CRON, sendMorningLists, SYNC_CRON, syncFromHq } from "./timer.ts";

type Env = Record<string, string | undefined>;
type Context = { waitUntil(work: Promise<unknown>): void };

/** Nobody waits for a timer, so Slack gets longer to answer. */
const TIMER_SLACK_MS = 10_000;

/** Kept between requests, so its Google token is reused. */
let store: Store | undefined;

function makeDeps(config: Config, context: Context, slackLimitMs?: number): Deps {
  store ??= new Store(config.google, fetch);
  return {
    config,
    store,
    slack: (method, body) => slackCall(config.botToken, method, body, fetch, slackLimitMs),
    now: () => new Date(),
    later: (work) => context.waitUntil(work),
  };
}

export default {
  async fetch(request: Request, env: Env, context: Context): Promise<Response> {
    const { config, missing } = readConfig(env);
    const route = `${request.method} ${new URL(request.url).pathname}`;
    if (route === "GET /health") return Response.json({ ok: missing.length === 0, missing });
    if (route !== "POST /slack/command" && route !== "POST /slack/interact") return new Response("Not found", { status: 404 });
    if (!config) return new Response("Not set up", { status: 503 });
    return handleSlack(request, makeDeps(config, context));
  },

  async scheduled(controller: { cron: string }, env: Env, context: Context): Promise<void> {
    const { cron } = controller;
    if (cron !== SYNC_CRON && cron !== MORNING_CRON) return console.error(`unknown timer: ${cron}`);
    const { config, missing } = readConfig(env);
    if (!config) return console.error(`missing secrets: ${missing.join(", ")}`);
    const [label, job] = cron === SYNC_CRON ? (["sync", syncFromHq] as const) : (["morning lists", sendMorningLists] as const);
    try {
      await job(makeDeps(config, context, TIMER_SLACK_MS));
    } catch (error) {
      logFailure(label, error);
    }
  },
};
