import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { config, setup, task, type Setup } from "./fakes.ts";
import worker from "./index.ts";
import { sendTask } from "./send.ts";
import { MORNING_CRON, sendMorningLists, SYNC_CRON, syncFromHq } from "./timer.ts";

const START = "2026-12-29T04:00:00.000Z";
const DAY = 24 * 60;
const LIMIT = 45;

/** The time this many minutes after the first run. */
const at = (minute: number) => new Date(Date.parse(START) + minute * 60_000).toISOString();

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  mock.method(console, "error", (...parts: unknown[]) => void logged.push(parts.join(" ")));
});
afterEach(() => mock.restoreAll());

/** Saves a task as HQ does. Its ID is only in its path. */
function save(t: Setup, id: string, minute: number, fields: object = {}) {
  const { id: _, ...data } = task({ title: `Sample ${id}`, updatedAt: at(minute), ...fields });
  t.store.put(`tasks/${id}`, data);
}

function gave(t: Setup, id: string, personId: string) {
  t.store.put(`tasks/${id}/history/h1`, { personId, action: "created", summary: "Gave", at: START });
}

function run(t: Setup, minute: number) {
  t.clock.now = new Date(at(minute));
  return syncFromHq(t.deps);
}

/** HQ after the first run, with nothing in it but `before`. */
async function started(before: (t: Setup) => void = () => {}) {
  const t = setup();
  before(t);
  assert.equal(await run(t, 0), 0);
  return t;
}

const state = (t: Setup) => t.store.data("slackState/sync");
const posts = (t: Setup) => t.called("chat.postMessage");
const receivers = (t: Setup) => posts(t).map((body) => body.channel);
/** The names of the tasks sent, such as "n3". */
const sentNames = (t: Setup) => posts(t).map((body) => body.text.split("Sample ")[1]);
const numbered = (count: number) => Array.from({ length: count }, (_, index) => `n${index}`);

describe("the first run", () => {
  it("remembers who has what, and sends nothing", async () => {
    const t = await started((t) => {
      save(t, "a", -5);
      save(t, "b", -DAY, { ownerId: "unassigned" });
      save(t, "c", -5, { status: "done" });
    });
    assert.deepEqual(state(t), { start: START, from: START, owners: { a: "mayank", b: "unassigned" } });
    assert.equal(t.calls.length, 0);
  });

  it("starts once when two runs begin together", async () => {
    const t = setup();
    assert.deepEqual(await Promise.all([syncFromHq(t.deps), syncFromHq(t.deps)]), [0, 0]);
    assert.equal(t.store.commits.length, 1);
  });

  it("sends nothing when an old task is edited, but sends it when it is reassigned", async () => {
    const t = await started((t) => save(t, "a", -DAY));
    save(t, "a", 1, { note: "Changed" });
    assert.equal(await run(t, 5), 0);
    save(t, "a", 6, { ownerId: "gaurav" });
    assert.equal(await run(t, 10), 1);
    assert.deepEqual(receivers(t), ["UGAU"]);

    save(t, "a", 11);
    assert.equal(await run(t, 15), 1);
    assert.deepEqual(receivers(t), ["UGAU", "UMAY"]);
  });
});

describe("tasks given in HQ", () => {
  it("sends a new task once, and nothing for an edit", async () => {
    const t = await started();
    save(t, "a", 1);
    gave(t, "a", "shrishti");
    assert.equal(await run(t, 5), 1);
    const [message] = posts(t);
    assert.equal(message.channel, "UMAY");
    assert.equal(message.text, "New task from Shrishti: Sample a");
    assert.ok(JSON.stringify(message.blocks).includes('"value":"a"'));
    assert.equal(t.store.data("slackTasks/a").channel, "D-UMAY");

    assert.equal(await run(t, 10), 0);
    save(t, "a", 11, { note: "Changed" });
    assert.equal(await run(t, 15), 0);
    assert.equal(t.calls.length, 1);
  });

  it("sends only open tasks whose owner is in Slack", async () => {
    const t = await started();
    save(t, "a", 1, { status: "done" });
    save(t, "b", 1, { status: "done", dropped: true });
    save(t, "c", 1, { ownerId: "unassigned" });
    assert.equal(await run(t, 5), 0);
    assert.equal(t.calls.length + t.store.paths("slackTasks/").length, 0);
  });

  it("sends a reassigned task to the new owner", async () => {
    const t = await started();
    save(t, "a", 1);
    await run(t, 5);
    save(t, "a", 6, { ownerId: "gaurav" });
    assert.equal(await run(t, 10), 1);
    assert.deepEqual(receivers(t), ["UMAY", "UGAU"]);
  });

  it("reads from ten minutes before the last task, but never before the start", async () => {
    const t = await started();
    save(t, "a", 1);
    await run(t, 5);
    assert.equal(state(t).from, START);

    save(t, "b", 30);
    await run(t, 45);
    assert.equal(state(t).from, at(20));
    // Saved late, as from a slow phone.
    save(t, "c", 21);
    assert.equal(await run(t, 50), 1);
    assert.deepEqual(sentNames(t), ["a", "b", "c"]);
  });

  it("never reads from later than ten minutes ago, even when a clock is wrong", async () => {
    const t = await started();
    save(t, "a", 500);
    save(t, "b", 1, { updatedAt: "today" });
    assert.equal(await run(t, 30), 2);
    assert.equal(state(t).from, at(20));
    assert.equal(await run(t, 35), 0);
  });

  it("still looks ten minutes back while a recent task is waiting", async () => {
    const t = await started();
    save(t, "a", 28);
    t.failingOnce.add("chat.postMessage");
    await run(t, 30);
    assert.equal(state(t).from, at(20));
  });

  it("writes its place only when it changed", async () => {
    const t = await started();
    save(t, "a", 30, { ownerId: "unassigned" });
    await run(t, 45);
    const { length } = t.store.commits;
    await run(t, 50);
    assert.equal(t.store.commits.length, length);
  });

  it("does not mind another run writing its place first", async () => {
    const t = await started();
    save(t, "a", 30, { ownerId: "unassigned" });
    t.store.meanwhile = () => t.store.patch("slackState/sync", { from: at(25) });
    assert.equal(await run(t, 45), 0);
    assert.equal(state(t).from, at(25));
  });
});

describe("many tasks", () => {
  it("sends 20 new tasks eight at a time, each once, within the call limit", async () => {
    const t = await started();
    numbered(20).forEach((id, index) => {
      save(t, id, 1 + index / 60);
      gave(t, id, "shrishti");
    });
    const used: number[] = [];
    const sent: number[] = [];
    for (const minute of [30, 35, 40, 45]) {
      const before = t.store.requests + t.calls.length;
      sent.push(await run(t, minute));
      // One more for the Google sign-in.
      used.push(t.store.requests + t.calls.length - before + 1);
    }
    assert.deepEqual(sent, [8, 8, 4, 0]);
    assert.deepEqual(sentNames(t), numbered(20));
    assert.equal(used[0], LIMIT);
    assert.ok(Math.max(...used) <= LIMIT, String(used));
  });

  it("stays within the call limit when every message fails", async () => {
    const t = await started();
    numbered(20).forEach((id) => save(t, id, 1, { inboxId: "gone" }));
    t.failing.add("chat.postMessage");
    const before = t.store.requests + t.calls.length;
    assert.equal(await run(t, 30), 0);
    assert.equal(posts(t).length, 8);
    assert.ok(t.store.requests + t.calls.length - before + 1 <= LIMIT);
  });

  it("goes on after one failed message, and sends it on the next run", async () => {
    const t = await started();
    for (const id of numbered(3)) save(t, id, 1);
    t.failingOnce.add("chat.postMessage");
    assert.equal(await run(t, 5), 2);
    assert.deepEqual(logged, ["send task: SlackError"]);
    assert.equal(await run(t, 10), 1);
    assert.deepEqual(sentNames(t), ["n0", "n1", "n2", "n0"]);
  });

  it("sends a new task before eight that keep failing", async () => {
    const t = await started();
    for (const id of numbered(8)) save(t, id, 1);
    t.failing.add("chat.postMessage");
    await run(t, 5);
    t.failing.clear();
    save(t, "new", 6);
    assert.equal(await run(t, 10), 8);
    assert.equal(sentNames(t)[8], "new");
    assert.equal(await run(t, 15), 1);
  });

  it("keeps its place for a task that keeps failing, for a day", async () => {
    const t = await started();
    save(t, "stuck", 1);
    save(t, "later", 60, { ownerId: "unassigned" });
    t.failing.add("chat.postMessage");
    await run(t, 90);
    assert.equal(state(t).from, at(1));
    await run(t, 1 + DAY);
    assert.equal(state(t).from, at(1));
    await run(t, 2 + DAY);
    assert.equal(state(t).from, at(50));
  });

  it("loses none of 20 tasks after two days without a run", async () => {
    const t = await started();
    numbered(20).forEach((id, index) => save(t, id, 30 + index));
    save(t, "later", 120, { ownerId: "unassigned" });
    const sent: number[] = [];
    for (const minute of [0, 5, 10, 15]) sent.push(await run(t, 2 * DAY + minute));
    assert.deepEqual(sent, [8, 8, 4, 0]);
    assert.deepEqual(sentNames(t), numbered(20));
    assert.equal(state(t).from, at(110));
  });

  it("reads on from the end of a full page", async () => {
    const t = await started();
    for (let index = 0; index < 200; index++) save(t, `old${index}`, 1 + index / 60, { status: "done" });
    save(t, "a", 10);
    assert.equal(await run(t, 60), 0);
    assert.equal(state(t).from, at(1 + 199 / 60));
    assert.equal(await run(t, 65), 1);
    assert.deepEqual(sentNames(t), ["a"]);
  });
});

describe("two runs at once", () => {
  it("sends once when the timer and a form send the same task", async () => {
    const t = await started();
    save(t, "a", 1);
    t.clock.now = new Date(at(5));
    const form = sendTask(t.deps, { ...t.store.data("tasks/a"), id: "a" }, "Hari Om Sample");
    await Promise.all([syncFromHq(t.deps), form]);
    assert.equal(posts(t).length, 1);
    assert.deepEqual(logged, []);
    assert.equal(await run(t, 10), 0);
  });

  it("leaves a task that is being sent alone, but keeps its place", async () => {
    const t = await started();
    save(t, "a", 1);
    save(t, "b", 60, { ownerId: "unassigned" });
    const claim = { ownerId: "mayank", giverName: "Hari Om Sample", claimedAt: at(79), channel: null, ts: null };
    t.store.put("slackTasks/a", claim);
    assert.equal(await run(t, 80), 0);
    assert.equal(state(t).from, at(1));
    assert.equal(await run(t, 85), 1);
  });

  it("does not count tasks being sent elsewhere towards its eight", async () => {
    const t = await started();
    const claim = { ownerId: "mayank", giverName: "HQ", claimedAt: at(4), channel: null, ts: null };
    for (const id of numbered(9)) {
      save(t, id, 1);
      t.store.put(`slackTasks/${id}`, claim);
    }
    t.store.patch("slackTasks/n8", { claimedAt: new Date(0).toISOString() });
    assert.equal(await run(t, 5), 1);
    assert.deepEqual(sentNames(t), ["n8"]);
  });
});

describe("who gave it", () => {
  const givers: [string, (t: Setup) => void, string][] = [
    ["Abhay when he signed as founder", (t) => gave(t, "a", "founder"), "Abhay"],
    ["HQ when nobody is recorded", () => {}, "HQ"],
    ["HQ when an unnamed admin gave it", (t) => gave(t, "a", "admin"), "HQ"],
    ["HQ when the history cannot be read", (t) => void t.store.broken.add("tasks/a/history"), "HQ"],
  ];
  for (const [name, prepare, giver] of givers) {
    it(`names ${name}`, async () => {
      const t = await started();
      save(t, "a", 1);
      t.store.put("tasks/a/history/h0", { personId: "gaurav", action: "updated", summary: "Edited", at: START });
      prepare(t);
      assert.equal(await run(t, 5), 1);
      assert.equal(posts(t)[0].text, `New task from ${giver}: Sample a`);
    });
  }

  it("names whoever asked, when the task began as a request", async () => {
    const t = await started();
    save(t, "a", 1, { inboxId: "r1" });
    save(t, "b", 2, { inboxId: "r2" });
    gave(t, "a", "hari-om");
    t.store.put("inbox/r1", { raisedBy: "gaurav" });
    t.store.broken.add("inbox/r2");
    assert.equal(await run(t, 5), 2);
    assert.deepEqual(posts(t).map((body) => body.text), ["New task from Gaurav: Sample a", "New task from HQ: Sample b"]);
    assert.deepEqual(logged, ["task giver: StoreDown"]);
  });
});

describe("the morning list", () => {
  it("goes to each person once a day, even when the timer fires twice at once", async () => {
    const t = setup();
    save(t, "a", -DAY, { dueDate: "2026-12-29" });
    save(t, "b", -DAY, { ownerId: "gaurav" });
    save(t, "c", -DAY, { ownerId: "hari-om", status: "done" });
    save(t, "d", -DAY, { ownerId: "unassigned" });
    const sent = await Promise.all([sendMorningLists(t.deps), sendMorningLists(t.deps)]);
    assert.equal(sent[0] + sent[1], 2);
    // Mayank is linked twice, and reached at the first ID.
    assert.deepEqual(receivers(t).sort(), ["UGAU", "UMAY"]);
    const message = posts(t).find((body) => body.channel === "UMAY");
    assert.equal(message.text, "Your tasks today");
    assert.ok(JSON.stringify(message.blocks).includes("Sample a\\nDue today"));
    assert.deepEqual(t.store.paths("slackState/").sort(), [
      "slackState/morning-2026-12-29-gaurav",
      "slackState/morning-2026-12-29-mayank",
    ]);
    assert.equal(await sendMorningLists(t.deps), 0);

    t.clock.now = new Date(at(DAY));
    assert.equal(await sendMorningLists(t.deps), 2);
  });

  it("uses the day in India", async () => {
    const t = setup();
    save(t, "a", -DAY);
    t.clock.now = new Date("2026-12-29T19:00:00.000Z");
    await sendMorningLists(t.deps);
    assert.deepEqual(t.store.paths("slackState/"), ["slackState/morning-2026-12-30-mayank"]);
  });

  it("goes on after one failure, and does not try that person again", async () => {
    const t = setup();
    save(t, "a", -DAY);
    save(t, "b", -DAY, { ownerId: "gaurav" });
    t.failingOnce.add("chat.postMessage");
    assert.equal(await sendMorningLists(t.deps), 1);
    assert.deepEqual(logged, ["morning list: SlackError"]);
    assert.equal(await sendMorningLists(t.deps), 0);
    assert.equal(posts(t).length, 2);
  });
});

describe("the Worker's timers", () => {
  const context = { waitUntil: () => {} };
  const requests: string[] = [];
  let down = false;

  /** Google and Slack over the network: an HQ with nothing in it. */
  async function answer(input: any, init: any): Promise<Response> {
    const url = String(input);
    requests.push(`${init.method} ${url.split("/").pop()}`);
    if (down) throw new Error("secret detail");
    if (url.includes("oauth2")) return Response.json({ access_token: "token", expires_in: 3600 });
    if (url.endsWith(":runQuery")) return Response.json([{}]);
    if (url.endsWith(":commit")) return Response.json({});
    return Response.json({}, { status: 404 });
  }

  async function secrets() {
    const algorithm = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
    const { privateKey } = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
    const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    return {
      SLACK_SIGNING_SECRET: "test-secret",
      SLACK_BOT_TOKEN: "test-token",
      GOOGLE_KEY: JSON.stringify({ ...config.google, private_key: der }),
      SLACK_TEAM: JSON.stringify({ team: config.team, people: config.people }),
    };
  }

  beforeEach(() => {
    requests.length = 0;
    down = false;
    mock.method(globalThis, "fetch", answer);
  });

  it("runs the sync, the morning lists or nothing, signing in once", async () => {
    const env = await secrets();
    await worker.scheduled({ cron: "0 0 * * *" }, env, context);
    assert.deepEqual(requests, []);
    await worker.scheduled({ cron: SYNC_CRON }, env, context);
    assert.deepEqual(requests, ["POST token", "GET sync", "POST documents:runQuery", "POST documents:commit"]);
    await worker.scheduled({ cron: MORNING_CRON }, env, context);
    assert.deepEqual(requests.slice(4), ["POST documents:runQuery"]);

    down = true;
    await worker.scheduled({ cron: SYNC_CRON }, env, context);
    assert.deepEqual(logged, ["sync: StoreDown"]);
  });

  it("logs only the names of missing secrets, and stops", async () => {
    await worker.scheduled({ cron: SYNC_CRON }, { ...(await secrets()), GOOGLE_KEY: "broken-key-text" }, context);
    assert.deepEqual(logged, ["missing secrets: GOOGLE_KEY"]);
    assert.deepEqual(requests, []);
  });
});
