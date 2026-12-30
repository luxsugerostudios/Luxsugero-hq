import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, it, mock, type TestContext } from "node:test";
import { config, setup, task, type Setup } from "./fakes.ts";
import { handleSlack } from "./handlers.ts";
import worker from "./index.ts";
import { logFailure, sendTask } from "./send.ts";
import { SlackError, slackCall } from "./slack.ts";
import { StoreDown } from "./store.ts";
import { syncFromHq } from "./timer.ts";

const NOT_LINKED = "Ask Hari Om to add you to HQ in Slack.";
const NOT_SAVED = "HQ did not answer, so this may not be saved. Press Create again. It will not make two.";
const CHANGED = "This task changed in HQ. Try again.";
const SEND_AGAIN = "HQ did not answer, so this may not be saved. Press Send again. It will not send two.";
const NOT_OPENED = "The form did not open. Try again.";
const CLOSED = "This task is already closed.";
const FOLDER = "https://drive.google.com/drive/folders/sample-folder-1";
const PROOF = "https://example.com/work/banner";
const DM = "D100";
const TS = "1700000000.000100";

function signed(path: string, body: string, now: Date, secret = config.signingSecret) {
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const digest = createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
  const headers = { "x-slack-request-timestamp": timestamp, "x-slack-signature": `v0=${digest}` };
  return new Request(`https://worker.example.com${path}`, { method: "POST", body, headers });
}

function command(t: Setup, text: string, fields: object = {}) {
  const body = new URLSearchParams({ team_id: "T1", user_id: "UHARI", trigger_id: "trigger", command: "/task", text, ...fields });
  return handleSlack(signed("/slack/command", body.toString(), t.clock.now), t.deps);
}

function interact(t: Setup, payload: object) {
  const full = { team: { id: "T1", domain: "sample-team" }, trigger_id: "trigger", ...payload };
  const body = new URLSearchParams({ payload: JSON.stringify(full) }).toString();
  return handleSlack(signed("/slack/interact", body, t.clock.now), t.deps);
}

/** Presses a button on a message, and waits for the work behind it. */
async function press(t: Setup, user: string, action: string, value: string, text = "New task from Hari: Sample banner") {
  const payload = {
    type: "block_actions",
    user: { id: user },
    channel: { id: DM },
    message: { ts: TS, text },
    actions: [{ action_id: action, value }],
  };
  const response = await interact(t, payload);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
  await t.settle();
}

function shortcut(t: Setup, fields: object = {}) {
  return interact(t, {
    type: "message_action",
    callback_id: "make_task",
    user: { id: "UHARI" },
    channel: { id: "C100" },
    message: { ts: TS, text: "\nBook the stall &amp; van\nAsk <@USHRI>" },
    ...fields,
  });
}

type Typed = { title?: string; owner?: string; due?: string; brand?: string; note?: string };

const full: Typed = { title: "Sample banner", owner: "mayank", due: "2027-01-01", brand: "skybox", note: "Blue one" };

function submit(t: Setup, user: string, callback: string, values: object, meta = "", id = "V1") {
  const view = { id, callback_id: callback, private_metadata: meta, state: { values } };
  return interact(t, { type: "view_submission", user: { id: user }, view });
}

function create(t: Setup, user: string, typed: Typed = full, id = "V1") {
  const values = {
    title: { value: { value: typed.title ?? null } },
    owner: { value: { selected_option: typed.owner ? { value: typed.owner } : null } },
    due: { value: { selected_date: typed.due ?? null } },
    brand: { value: { selected_option: typed.brand ? { value: typed.brand } : null } },
    note: { value: { value: typed.note ?? null } },
  };
  return submit(t, user, "task_create", values, "", id);
}

const META = JSON.stringify({ id: "t1", channel: DM, ts: TS });
const done = (t: Setup, user: string, link: string, meta = META) =>
  submit(t, user, "task_done", { link: { value: { value: link } } }, meta);
const stuck = (t: Setup, user: string, line: string) =>
  submit(t, user, "task_stuck", { line: { value: { value: line } } }, META);

const CLEAR = { response_action: "clear" };
const errors = (fields: object) => ({ response_action: "errors", errors: fields });

/** A task that Shrishti gave to Mayank, already sent to him. */
function given(t: Setup, fields: object = {}) {
  t.store.put("tasks/t1", task(fields));
  t.store.put("tasks/t1/history/t1-created", { personId: "shrishti", action: "created", summary: "Gave", at: "" });
  t.store.put("slackTasks/t1", { ownerId: "mayank", giverName: "Shrishti Sample", claimedAt: "", channel: DM, ts: TS });
}

/** Saves at once, but holds back the store's answer to the first commit that `match`es. */
function slowCommit(t: Setup, match: string) {
  const commit = t.store.commit.bind(t.store);
  let release = () => {};
  let reach = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const reached = new Promise<void>((resolve) => (reach = resolve));
  let held = false;
  t.store.commit = async (writes) => {
    const result = await commit(writes);
    if (held || !writes[0].path.startsWith(match)) return result;
    held = true;
    reach();
    await gate;
    return result;
  };
  return { reached, release: () => release() };
}

/** Lets the form's time run out while `slow` is waiting, and returns what the person sees. */
async function runOut(context: TestContext, slow: { reached: Promise<void> }, answer: Promise<Response>) {
  await slow.reached;
  // One more turn, so the time limit is set before the clock moves.
  await new Promise((resolve) => setImmediate(resolve));
  context.mock.timers.tick(2500);
  return (await answer).json();
}

const block = (view: any, id: string) => view.blocks.find((item: any) => item.block_id === id)?.element;
const buttons = (message: any): string[] =>
  message.blocks.flatMap((item: any) => (item.type === "actions" ? item.elements.map((button: any) => button.text.text) : []));

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  mock.method(console, "error", (...parts: unknown[]) => void logged.push(parts.join(" ")));
});
afterEach(() => mock.restoreAll());

describe("who may ask", () => {
  it("refuses a bad signature", async () => {
    const t = setup();
    const response = await handleSlack(signed("/slack/command", "team_id=T1&user_id=UHARI", t.clock.now, "wrong"), t.deps);
    assert.equal(response.status, 401);
    assert.equal(t.calls.length, 0);
  });

  it("refuses unreadable input", async () => {
    const t = setup();
    for (const [path, body] of [
      ["/slack/command", "nothing"],
      ["/slack/interact", "nothing"],
      ["/slack/interact", "payload=%7Bbroken"],
      ["/slack/interact", "payload=null"],
      ["/slack/interact", "payload=%7B%7D"],
    ]) {
      assert.equal((await handleSlack(signed(path, body, t.clock.now), t.deps)).status, 400, body);
    }
  });

  it("answers another workspace with the text only", async () => {
    const t = setup();
    const answers = [
      await command(t, "do this", { team_id: "T2" }),
      await shortcut(t, { team: { id: "T2", domain: "other" } }),
    ];
    for (const answer of answers) assert.equal(((await answer.json()) as any).text, NOT_LINKED);
    await t.settle();
    assert.equal(t.calls.length + t.store.reads + t.store.commits.length, 0);
  });

  it("tells an unlinked person, privately", async () => {
    const t = setup();
    const answer = await command(t, "do this", { user_id: "UNEW" });
    assert.deepEqual(await answer.json(), { response_type: "ephemeral", text: NOT_LINKED });
    assert.equal(t.calls.length, 0);

    given(t);
    await shortcut(t, { user: { id: "UNEW" } });
    await press(t, "UNEW", "task_start", "t1");
    await create(t, "UNEW");
    await t.settle();
    assert.deepEqual(t.calls, Array(3).fill({ method: "chat.postMessage", body: { channel: "UNEW", text: NOT_LINKED } }));
    assert.equal(t.store.commits.length, 0);
  });
});

describe("opening the form", () => {
  it("fills in person, date and brand from the command", async () => {
    const t = setup();
    const response = await command(t, "Shrishti: ads live Friday #skybox");
    assert.equal(await response.text(), "");
    const [{ trigger_id, view }] = t.called("views.open");
    assert.equal(trigger_id, "trigger");
    assert.equal(block(view, "title").initial_value, "ads live");
    assert.equal(block(view, "owner").initial_option.value, "shrishti");
    assert.equal(block(view, "due").initial_date, "2027-01-01");
    assert.equal(block(view, "brand").initial_option.value, "skybox");
    assert.equal(t.store.reads, 0);
  });

  it("opens blank for an empty command", async () => {
    const t = setup();
    await command(t, "");
    const [{ view }] = t.called("views.open");
    assert.ok(!("initial_value" in block(view, "title")));
    assert.ok(!("initial_option" in block(view, "owner")));
  });

  it("says so when Slack does not open the form", async () => {
    const t = setup();
    t.failing.add("views.open");
    const response = await command(t, "secret plan");
    assert.equal(((await response.json()) as any).text, "The form did not open. Try again.");
    assert.deepEqual(logged, ["open form: SlackError (channel_not_found)"]);
  });

  it("tells the person when a button or the message menu does not open its form", async () => {
    const t = setup();
    given(t);
    t.failing.add("views.open");
    await press(t, "UMAY", "task_done", "t1");
    await press(t, "UMAY", "task_stuck", "t1");
    await shortcut(t);
    await t.settle();
    const told = t.called("chat.postMessage");
    assert.deepEqual(told.map((body) => body.channel), ["UMAY", "UMAY", "UHARI"]);
    assert.ok(told.every((body) => body.text === NOT_OPENED));
    assert.deepEqual(logged, Array(3).fill("open form: SlackError (channel_not_found)"));

    // It may have opened after all.
    t.slackError.text = "unreachable";
    await press(t, "UMAY", "task_done", "t1");
    assert.equal(t.called("chat.postMessage").at(-1).text, "Slack was slow. If the form did not open, try again.");
  });

  it("makes a task from a message, with a link back", async () => {
    const t = setup();
    assert.equal(await (await shortcut(t)).text(), "");
    await t.settle();
    const [{ view }] = t.called("views.open");
    assert.equal(block(view, "title").initial_value, "Book the stall & van");
    assert.equal(
      block(view, "note").initial_value,
      "Book the stall & van\nAsk Shrishti Sample\n\nhttps://sample-team.slack.com/archives/C100/p1700000000000100",
    );
    assert.equal(t.store.reads, 0);
  });

  it("keeps the whole link when the message is long", async () => {
    const t = setup();
    await shortcut(t, { message: { ts: TS, text: "word ".repeat(1000) } });
    await t.settle();
    const note = block(t.called("views.open")[0].view, "note").initial_value;
    assert.ok(note.length <= 2000 && note.length > 1900);
    assert.ok(note.endsWith("\n\nhttps://sample-team.slack.com/archives/C100/p1700000000000100"));
  });

  it("leaves the link out when any part looks wrong", async () => {
    const t = setup();
    const odd = [
      { team: { id: "T1", domain: "evil.example.com/x?" } },
      { team: { id: "T1" } },
      { channel: { id: "C1/../x" } },
      { message: { ts: "soon", text: "Plain" } },
    ];
    for (const fields of odd) await shortcut(t, { message: { ts: TS, text: "Plain" }, ...fields });
    await t.settle();
    const notes = t.called("views.open").map(({ view }) => block(view, "note").initial_value);
    assert.deepEqual(notes, Array(4).fill("Plain"));
  });
});

describe("Create", () => {
  it("names each missing or wrong field and saves nothing", async () => {
    const t = setup();
    const answer = async (typed: Typed) => (await create(t, "UHARI", typed)).json();
    assert.deepEqual(await answer({}), errors({ title: "Add a title.", owner: "Pick a person.", due: "Pick a date." }));
    assert.deepEqual(await answer({ ...full, due: "2026-12-28" }), errors({ due: "Pick today or a later date." }));
    assert.deepEqual(await answer({ ...full, owner: "stranger" }), errors({ owner: "Pick someone from the list." }));
    assert.equal(t.store.commits.length, 0);
  });

  it("saves the task, closes the form and messages the person once", async () => {
    const t = setup();
    assert.deepEqual(await (await create(t, "UHARI")).json(), CLEAR);
    await t.settle();
    const saved = t.store.data("tasks/slack-V1");
    assert.equal(saved.title, "Sample banner");
    assert.equal(saved.ownerId, "mayank");
    assert.equal(saved.givenDate, "2026-12-29");
    const [message, ...rest] = t.called("chat.postMessage");
    assert.equal(rest.length, 0);
    assert.equal(message.channel, "UMAY");
    assert.equal(message.text, "New task from Hari: Sample banner");
    assert.deepEqual(buttons(message), ["Start", "Done", "I'm stuck"]);
    assert.deepEqual(t.store.data("slackTasks/slack-V1"), {
      ownerId: "mayank", giverName: "Hari Om Sample", claimedAt: "2026-12-29T04:00:00.000Z", channel: "D-UMAY", ts: "1800000000.000001", tries: 1,
    });
  });

  it("keeps what was typed, apart from emails and @", async () => {
    const t = setup();
    await create(t, "UHARI", { ...full, title: "Check a < b and c > d", note: "ask @studio or a@b.co" });
    const { title, note } = t.store.data("tasks/slack-V1");
    assert.equal(title, "Check a < b and c > d");
    assert.equal(note, "ask studio or (email removed)");
  });

  it("writes once and sends once when submitted again", async () => {
    const t = setup();
    await create(t, "UHARI");
    await t.settle();
    assert.deepEqual(await (await create(t, "UHARI")).json(), CLEAR);
    await t.settle();
    assert.equal(t.store.paths("tasks/slack-V1/history").length, 1);
    assert.equal(t.called("chat.postMessage").length, 1);
  });

  it("writes once and sends once when two submits race", async () => {
    const t = setup();
    const answers = await Promise.all([create(t, "UHARI"), create(t, "UHARI")]);
    for (const answer of answers) assert.deepEqual(await answer.json(), CLEAR);
    await t.settle();
    assert.equal(t.store.commits.filter(([write]) => write.path === "tasks/slack-V1").length, 1);
    assert.equal(t.called("chat.postMessage").length, 1);
    assert.deepEqual(logged, []);
  });

  const FIRST_SAVED = errors({ title: "The first version was already saved. Close this form and change it in HQ." });
  const edits: [string, string, Typed, Typed, string, string][] = [
    ["a task was renamed", "UHARI", full, { ...full, title: "Other banner" }, "tasks/slack-V1", "UMAY"],
    ["a task got a new owner", "UHARI", full, { ...full, owner: "gaurav" }, "tasks/slack-V1", "UMAY"],
    ["a task got a new date", "UHARI", full, { ...full, due: "2027-01-02" }, "tasks/slack-V1", "UMAY"],
    ["a task lost its brand", "UHARI", full, { ...full, brand: undefined }, "tasks/slack-V1", "UMAY"],
    ["a task got a new note", "UHARI", full, { ...full, note: "Red one" }, "tasks/slack-V1", "UMAY"],
    ["a request got a new note", "UMAY", { ...full, owner: "gaurav" }, { ...full, owner: "gaurav", note: "Red" }, "inbox/slack-V1", "UGAU"],
    ["a request went to someone else", "UMAY", { ...full, owner: "gaurav" }, { ...full, owner: "shrishti" }, "inbox/slack-V1", "UGAU"],
    ["a task became a request", "UMAY", full, { ...full, owner: "gaurav" }, "tasks/slack-V1", "UMAY"],
    ["a request became a task", "UMAY", { ...full, owner: "gaurav" }, full, "inbox/slack-V1", "UGAU"],
  ];
  for (const [name, user, first, second, path, receiver] of edits) {
    it(`keeps the first version, and says so, when ${name}`, async () => {
      const t = setup();
      await create(t, user, first);
      const saved = structuredClone(t.store.data(path));
      // As if the first answer came too late, so its message was never sent.
      await t.settle();
      t.calls.length = 0;
      for (const sent of t.store.paths("slackTasks/")) t.store.docs.delete(sent);

      assert.deepEqual(await (await create(t, user, second)).json(), FIRST_SAVED);
      await t.settle();
      assert.deepEqual(t.store.data(path), saved);
      assert.equal(t.store.paths("tasks/slack-V1").filter((item) => !item.includes("history")).length + t.store.paths("inbox/").length, 1);
      assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), [receiver]);

      await create(t, user, second);
      await t.settle();
      assert.equal(t.called("chat.postMessage").length, 1);
    });
  }

  it("keeps the form open when HQ is down", async () => {
    const t = setup();
    t.store.down = true;
    assert.deepEqual(await (await create(t, "UHARI")).json(), errors({ title: NOT_SAVED }));
    t.store.down = false;
    assert.deepEqual(await (await create(t, "UHARI")).json(), CLEAR);
  });

  it("does not call a conflict saved when nothing was saved", async () => {
    const t = setup();
    t.store.commit = async () => "conflict";
    assert.deepEqual(await (await create(t, "UHARI")).json(), errors({ title: NOT_SAVED }));
    await t.settle();
    assert.equal(t.calls.length, 0);
  });

  it("gives up after 2.5 seconds, before Slack does", async (context) => {
    const t = setup();
    t.store.hang = true;
    context.mock.timers.enable({ apis: ["setTimeout"] });
    let answered = false;
    const answer = create(t, "UHARI").finally(() => (answered = true));
    const wait = () => new Promise((resolve) => setImmediate(resolve));
    // The signature check runs outside this thread and can take any time, so wait for the store itself.
    await t.store.reached;
    // One more turn, so the time limit is set before the clock moves.
    await wait();
    context.mock.timers.tick(2499);
    await wait();
    assert.equal(answered, false);
    context.mock.timers.tick(1);
    assert.deepEqual(await (await answer).json(), errors({ title: NOT_SAVED }));
    assert.equal(t.calls.length, 0);
  });
});

describe("a form that is saved after its time ran out", () => {
  const late: [string, string, Typed, string][] = [
    ["task", "UHARI", full, "UMAY"],
    ["request", "UMAY", { ...full, owner: "gaurav" }, "UGAU"],
  ];
  for (const [kind, user, typed, receiver] of late) {
    it(`still sends the ${kind}, and only once when Create is pressed again`, async (context) => {
      const t = setup();
      const slow = slowCommit(t, kind === "task" ? "tasks/" : "inbox/");
      context.mock.timers.enable({ apis: ["setTimeout"] });
      assert.deepEqual(await runOut(context, slow, create(t, user, typed)), errors({ title: NOT_SAVED }));
      assert.equal(t.calls.length, 0);
      slow.release();
      await t.settle();
      assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), [receiver]);

      assert.deepEqual(await (await create(t, user, typed)).json(), CLEAR);
      await t.settle();
      assert.equal(t.called("chat.postMessage").length, 1);
    });
  }

  it("sends once when Create is pressed again before the first one is through", async (context) => {
    const t = setup();
    const slow = slowCommit(t, "tasks/");
    context.mock.timers.enable({ apis: ["setTimeout"] });
    await runOut(context, slow, create(t, "UHARI"));
    assert.deepEqual(await (await create(t, "UHARI")).json(), CLEAR);
    slow.release();
    await t.settle();
    assert.equal(t.called("chat.postMessage").length, 1);
  });

  it("shows a finished task as done", async (context) => {
    const t = setup();
    given(t);
    const slow = slowCommit(t, "attachments/");
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const text = "HQ did not answer, so this may not be saved. Press Mark done again.";
    assert.deepEqual(await runOut(context, slow, done(t, "UMAY", PROOF)), errors({ link: text }));
    slow.release();
    await t.settle();
    assert.equal(t.called("chat.update").length, 1);
    assert.equal(t.store.data("slackTasks/t1").ts, null);
    assert.deepEqual(logged, ["task_done: StoreDown (out of time)"]);
  });

  it("still sends a stuck note, and only once when Send is pressed again", async (context) => {
    const t = setup();
    given(t);
    const slow = slowCommit(t, "tasks/");
    context.mock.timers.enable({ apis: ["setTimeout"] });
    assert.deepEqual(await runOut(context, slow, stuck(t, "UMAY", "no photos")), errors({ line: SEND_AGAIN }));
    slow.release();
    await t.settle();
    assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), ["USHRI"]);
    assert.deepEqual(await (await stuck(t, "UMAY", "no photos")).json(), CLEAR);
    await t.settle();
    assert.equal(t.called("chat.postMessage").length, 1);
    assert.equal(t.store.paths("tasks/t1/history/").length, 2);
  });

  it("logs why it could not be saved", async () => {
    const t = setup();
    t.store.down = true;
    await create(t, "UHARI");
    assert.deepEqual(logged, ["task_create: StoreDown (down)"]);
  });
});

describe("the log", () => {
  it("shows the code of a Slack error or our own text, and nothing else", async () => {
    const hostile = async () => Response.json({ ok: false, error: "Sample banner for a@b.co\nxoxb-token" });
    await slackCall("test-token", "views.open", {}, hostile as typeof fetch).catch((error) => logFailure("open form", error));
    logFailure("send", new SlackError("invalid_auth"));
    logFailure("save", new StoreDown("commit: http 403"));
    logFailure("build", new TypeError("Sample banner is not a function"));
    logFailure("odd", "Sample banner");
    assert.deepEqual(logged, [
      "open form: SlackError (other)",
      "send: SlackError (invalid_auth)",
      "save: StoreDown (commit: http 403)",
      "build: TypeError",
      "odd: unknown",
    ]);
  });
});

describe("sendTask", () => {
  const claimed = (fields: object) =>
    ({ ownerId: "mayank", giverName: "Hari Om Sample", claimedAt: "2026-12-29T03:59:00.000Z", channel: null, ts: null, tries: 1, ...fields });

  it("sends again after a failed send", async () => {
    const t = setup();
    t.failing.add("chat.postMessage");
    await assert.rejects(sendTask(t.deps, task() as any, "Hari Om Sample"), SlackError);
    t.failing.clear();
    await sendTask(t.deps, task() as any, "Hari Om Sample");
    assert.equal(t.called("chat.postMessage").length, 2);
    assert.equal(t.store.data("slackTasks/t1").channel, "D-UMAY");
  });

  it("leaves a fresh claim alone and retakes one over five minutes old", async () => {
    const t = setup();
    t.store.put("slackTasks/t1", claimed({ claimedAt: "2026-12-29T03:55:00.000Z" }));
    await sendTask(t.deps, task() as any, "Hari Om Sample");
    assert.equal(t.calls.length, 0);
    t.clock.now = new Date("2026-12-29T04:00:01.000Z");
    await sendTask(t.deps, task() as any, "Hari Om Sample");
    assert.equal(t.called("chat.postMessage").length, 1);
  });

  it("sends to a new owner, but never twice to the same one", async () => {
    const t = setup();
    t.store.put("slackTasks/t1", claimed({ claimedAt: "2026-12-01T00:00:00.000Z", channel: DM, ts: TS }));
    await sendTask(t.deps, task() as any, "Hari Om Sample");
    assert.equal(t.calls.length, 0);
    await sendTask(t.deps, task({ ownerId: "gaurav" }) as any, "Hari Om Sample");
    assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), ["UGAU"]);
    assert.equal(t.store.data("slackTasks/t1").ownerId, "gaurav");
  });

  it("sends once when two runs retake the same claim", async () => {
    const t = setup();
    t.store.put("slackTasks/t1", claimed({ claimedAt: "2026-12-01T00:00:00.000Z" }));
    await Promise.all([1, 2].map(() => sendTask(t.deps, task() as any, "Hari Om Sample")));
    assert.equal(t.called("chat.postMessage").length, 1);
  });

  /** Runs `change` while the first message is on its way, then lets it arrive or fail. */
  function duringSend(t: Setup, change: () => Promise<unknown>, fail = false) {
    const slack = t.deps.slack;
    t.deps.slack = async (method, body) => {
      t.deps.slack = slack;
      await change();
      if (fail) t.failingOnce.add(method);
      return slack(method, body);
    };
  }

  for (const fail of [false, true]) {
    it(`keeps the new owner's record when the task is reassigned while an earlier message ${fail ? "fails" : "goes out"}`, async () => {
      const t = setup();
      duringSend(t, () => sendTask(t.deps, task({ ownerId: "gaurav" }) as any, "Hari Om Sample"), fail);
      await sendTask(t.deps, task() as any, "Hari Om Sample").catch(() => {});
      assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), ["UGAU", "UMAY"]);
      const { ownerId, channel, claimedAt } = t.store.data("slackTasks/t1");
      assert.deepEqual([ownerId, channel, claimedAt], ["gaurav", "D-UGAU", t.clock.now.toISOString()]);
    });
  }

  it("does not write over a claim taken between reading and recording", async () => {
    const t = setup();
    const theirs = claimed({ ownerId: "gaurav", channel: "D-UGAU", ts: TS });
    duringSend(t, async () => {
      t.store.meanwhile = () => t.store.put("slackTasks/t1", theirs);
    });
    await sendTask(t.deps, task() as any, "Hari Om Sample");
    assert.deepEqual(t.store.data("slackTasks/t1"), theirs);
  });

  it("fails when HQ is too busy to take the claim", async () => {
    const t = setup();
    t.store.commit = async () => "conflict";
    await assert.rejects(sendTask(t.deps, task() as any, "Hari Om Sample"), StoreDown);
    assert.equal(t.calls.length, 0);
  });

  it("counts tries for one owner, and starts again for a new one", async () => {
    const t = setup();
    const tries = () => t.store.data("slackTasks/t1").tries;
    t.failing.add("chat.postMessage");
    const fail = (fields = {}) => assert.rejects(sendTask(t.deps, task(fields) as any, "Hari Om Sample"), SlackError);
    await fail();
    await fail();
    assert.equal(tries(), 2);
    t.slackError.text = "unreachable";
    await fail();
    assert.equal(tries(), 6);
    await fail({ ownerId: "gaurav" });
    assert.equal(tries(), 4);
  });

  it("counts a message that cannot be built as a try", async () => {
    const t = setup();
    await assert.rejects(sendTask(t.deps, task({ title: null }) as any, "Hari Om Sample"), TypeError);
    const { tries, claimedAt } = t.store.data("slackTasks/t1");
    assert.deepEqual([tries, claimedAt], [1, new Date(0).toISOString()]);
    assert.equal(t.calls.length, 0);
  });

  /** Makes the next commits that change a claim fail, as a busy database does. */
  function busyRecords(t: Setup, count: number) {
    const commit = t.store.commit.bind(t.store);
    t.store.commit = async (writes) => ("patch" in writes[0] && count-- > 0 ? "conflict" : commit(writes));
  }

  it("records a sent message again when HQ was busy", async () => {
    const t = setup();
    busyRecords(t, 1);
    assert.equal(await sendTask(t.deps, task() as any, "Hari Om Sample"), true);
    assert.equal(t.store.data("slackTasks/t1").channel, "D-UMAY");
    assert.deepEqual(logged, []);
  });

  it("says in the log when a sent message was not recorded", async () => {
    const t = setup();
    busyRecords(t, 2);
    assert.equal(await sendTask(t.deps, task() as any, "Hari Om Sample"), true);
    assert.equal(t.store.data("slackTasks/t1").ts, null);
    assert.deepEqual(logged, ["record message: StoreDown (not recorded)"]);
  });

  it("uses the record it is given instead of reading it", async () => {
    const t = setup();
    assert.equal(await sendTask(t.deps, task() as any, "Hari Om Sample", null), true);
    assert.equal(t.store.reads, 1);
    const record = await t.store.get("slackTasks/t1");
    assert.equal(await sendTask(t.deps, task() as any, "Hari Om Sample", record), false);
    assert.equal(t.called("chat.postMessage").length, 1);
  });

  it("does nothing for a finished task", async () => {
    const t = setup();
    assert.equal(await sendTask(t.deps, task({ status: "done" }) as any, "Hari Om Sample"), false);
    assert.equal(t.calls.length + t.store.commits.length, 0);
  });

  it("does nothing for an owner who is not in Slack", async () => {
    const t = setup();
    await sendTask(t.deps, task({ ownerId: "unassigned" }) as any, "Hari Om Sample");
    assert.equal(t.calls.length + t.store.commits.length, 0);
  });
});

describe("requests", () => {
  const ACCEPTED = "This request was already accepted.";
  const REQUEST_CLOSED = "This request is closed.";

  /** Mayank asks Gaurav. */
  async function asked() {
    const t = setup();
    assert.deepEqual(await (await create(t, "UMAY", { ...full, owner: "gaurav" })).json(), CLEAR);
    await t.settle();
    return t;
  }

  it("asks the person instead of giving the task", async () => {
    const t = await asked();
    assert.equal(t.store.paths("tasks/").length, 0);
    assert.equal(t.store.data("inbox/slack-V1").status, "new");
    const [message] = t.called("chat.postMessage");
    assert.equal(message.channel, "UGAU");
    assert.deepEqual(buttons(message), ["Accept"]);
    assert.equal(t.store.data("slackTasks/request-slack-V1-gaurav").channel, "D-UGAU");
  });

  it("saves a task for yourself straight away", async () => {
    const t = setup();
    await create(t, "UMAY");
    assert.equal(t.store.data("tasks/slack-V1").ownerId, "mayank");
  });

  it("becomes one task when accepted twice", async () => {
    const t = await asked();
    await press(t, "UGAU", "request_accept", "slack-V1");
    const id = "slack-accept-slack-V1";
    assert.equal(t.store.data(`tasks/${id}`).ownerId, "gaurav");
    const [update] = t.called("chat.update");
    assert.equal(update.channel, DM);
    assert.equal(update.ts, TS);
    assert.equal(update.text, "You accepted a task from Mayank: Sample banner");
    assert.deepEqual(buttons(update), ["Start", "Done", "I'm stuck"]);

    const commits = t.store.commits.length;
    await press(t, "UGAU", "request_accept", "slack-V1");
    assert.equal(t.store.commits.length, commits);
    assert.equal(t.store.paths(`tasks/${id}/history`).length, 1);
  });

  it("brings back the task's buttons when the message was not updated", async () => {
    const t = await asked();
    const id = "slack-accept-slack-V1";
    t.failing.add("chat.update");
    await press(t, "UGAU", "request_accept", "slack-V1");
    t.failing.clear();
    const sent = t.called("chat.postMessage").length;

    await press(t, "UGAU", "request_accept", "slack-V1");
    const update = t.called("chat.update").at(-1);
    assert.deepEqual([update.channel, update.ts], [DM, TS]);
    assert.equal(update.text, "You accepted a task from Mayank: Sample banner");
    assert.deepEqual(buttons(update), ["Start", "Done", "I'm stuck"]);

    t.store.patch(`tasks/${id}`, { lane: "doing" });
    await press(t, "UGAU", "request_accept", "slack-V1");
    assert.deepEqual(buttons(t.called("chat.update").at(-1)), ["Done", "I'm stuck"]);
    assert.equal(t.called("chat.postMessage").length, sent);
  });

  it("records the message of a task accepted in HQ, and writes nothing else", async () => {
    const t = await asked();
    t.store.put("tasks/t7", task({ id: "t7", ownerId: "gaurav" }));
    t.store.patch("inbox/slack-V1", { status: "picked_up", taskId: "t7" });
    const before = t.store.commits.length;
    await press(t, "UGAU", "request_accept", "slack-V1");
    assert.deepEqual(t.store.commits.slice(before).map((writes) => writes.map((write) => write.path)), [["slackTasks/t7"]]);
    const { giverName, ts } = t.store.data("slackTasks/t7");
    assert.deepEqual([giverName, ts], ["Mayank Sample", TS]);
    assert.equal(t.called("chat.update")[0].text, "You accepted a task from Mayank: Sample banner");
  });

  const halfAccepted: [string, object][] = [
    ["is still new", {}],
    ["is picked up with no task named", { status: "picked_up", taskId: null }],
  ];
  for (const [name, fields] of halfAccepted) {
    it(`makes no second task when HQ made one and the request ${name}`, async () => {
      const t = await asked();
      t.store.put("tasks/hq-1", task({ id: "hq-1", ownerId: "gaurav", inboxId: "slack-V1" }));
      t.store.patch("inbox/slack-V1", fields);
      const before = t.store.commits.length;
      await press(t, "UGAU", "request_accept", "slack-V1");
      assert.deepEqual(t.store.paths("tasks/"), ["tasks/hq-1"]);
      assert.deepEqual(t.store.commits.slice(before).map((writes) => writes.map((write) => write.path)), [["slackTasks/hq-1"]]);
      const [update] = t.called("chat.update");
      assert.equal(update.text, "You accepted a task from Mayank: Sample banner");
      assert.deepEqual(buttons(update), ["Start", "Done", "I'm stuck"]);
    });
  }

  it("makes no second task when HQ gave the request to someone else", async () => {
    const t = await asked();
    t.store.put("tasks/hq-1", task({ id: "hq-1", ownerId: "shrishti", inboxId: "slack-V1" }));
    await press(t, "UGAU", "request_accept", "slack-V1");
    assert.deepEqual(t.store.paths("tasks/"), ["tasks/hq-1"]);
    assert.deepEqual(t.called("chat.postMessage").at(-1), { channel: "UGAU", text: ACCEPTED });
  });

  it("tells the sender when the request could not be sent", async () => {
    const t = setup();
    t.failingOnce.add("chat.postMessage");
    assert.deepEqual(await (await create(t, "UMAY", { ...full, owner: "gaurav" })).json(), CLEAR);
    await t.settle();
    const text = "Saved in HQ, but the message to Gaurav Sample was not sent. Tell them yourself.";
    assert.deepEqual(t.called("chat.postMessage").at(-1), { channel: "UMAY", text });
    assert.deepEqual(logged, ["task_create: SlackError (channel_not_found)"]);
  });

  it("does not call a request unsent when only its record failed", async () => {
    const t = setup();
    const commit = t.store.commit.bind(t.store);
    t.store.commit = async (writes) => {
      if (writes.some((write) => "patch" in write)) throw new StoreDown("down");
      return commit(writes);
    };
    await create(t, "UMAY", { ...full, owner: "gaurav" });
    await t.settle();
    assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), ["UGAU"]);
    assert.deepEqual(logged, ["record message: StoreDown (down)"]);
  });

  it("tells the sender when nobody is on the request any more", async () => {
    for (const assignees of [[], undefined]) {
      const t = await asked();
      t.store.patch("inbox/slack-V1", { assignees });
      await create(t, "UMAY", { ...full, owner: "gaurav" });
      await t.settle();
      const text = "Saved in HQ, but nobody was told. Tell someone yourself.";
      assert.deepEqual(t.called("chat.postMessage").at(-1), { channel: "UMAY", text });
      assert.deepEqual(logged, []);
    }
  });

  it("tells the sender when HQ was too busy to send the request", async () => {
    const t = setup();
    const commit = t.store.commit.bind(t.store);
    t.store.commit = async (writes) => (writes[0].path.startsWith("slackTasks/") ? "conflict" : commit(writes));
    await create(t, "UMAY", { ...full, owner: "gaurav" });
    await t.settle();
    const text = "Saved in HQ, but the message to Gaurav Sample was not sent. Tell them yourself.";
    assert.deepEqual(t.calls.map((call) => call.body), [{ channel: "UMAY", text }]);
  });

  it("says nothing extra when two submits race", async () => {
    const t = setup();
    const ask = () => create(t, "UMAY", { ...full, owner: "gaurav" });
    for (const answer of await Promise.all([ask(), ask()])) assert.deepEqual(await answer.json(), CLEAR);
    await t.settle();
    assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), ["UGAU"]);
  });

  it("only says it was accepted when the task is closed or someone else's", async () => {
    const t = await asked();
    t.store.patch("inbox/slack-V1", { status: "picked_up", taskId: "t7" });
    const before = t.store.commits.length;
    for (const fields of [{ ownerId: "gaurav", status: "done" }, { ownerId: "shrishti" }]) {
      t.store.put("tasks/t7", task({ id: "t7", ...fields }));
      await press(t, "UGAU", "request_accept", "slack-V1");
      assert.deepEqual(t.called("chat.postMessage").at(-1), { channel: "UGAU", text: ACCEPTED });
    }
    assert.equal(t.called("chat.update").length, 0);
    assert.equal(t.store.commits.length, before);
  });

  it("records the message, so the timer does not send the task again", async () => {
    const t = await asked();
    await press(t, "UGAU", "request_accept", "slack-V1");
    const id = "slack-accept-slack-V1";
    const { channel, ts, ownerId, giverName } = t.store.data(`slackTasks/${id}`);
    assert.deepEqual({ channel, ts, ownerId, giverName }, { channel: DM, ts: TS, ownerId: "gaurav", giverName: "Mayank Sample" });
    const before = t.calls.length;
    await sendTask(t.deps, t.store.data(`tasks/${id}`), "Mayank Sample");
    assert.equal(t.calls.length, before);
  });

  it("says so when it was accepted in HQ, even at the last moment", async () => {
    const t = await asked();
    t.store.meanwhile = () => {
      t.store.put("tasks/t7", task({ id: "t7", ownerId: "shrishti" }));
      t.store.patch("inbox/slack-V1", { status: "picked_up", taskId: "t7" });
    };
    await press(t, "UGAU", "request_accept", "slack-V1");
    assert.equal(t.called("chat.postMessage").at(-1).text, ACCEPTED);
    assert.deepEqual(t.store.paths("tasks/"), ["tasks/t7"]);
  });

  const closed: [string, (t: Setup) => void][] = [
    ["closed in HQ", (t) => t.store.patch("inbox/slack-V1", { status: "done" })],
    ["picked up, and its task is gone", (t) => t.store.patch("inbox/slack-V1", { status: "picked_up", taskId: "t7" })],
    ["deleted", (t) => void t.store.docs.delete("inbox/slack-V1")],
  ];
  for (const [name, change] of closed) {
    it(`says the request is closed when it was ${name}`, async () => {
      const t = await asked();
      change(t);
      const before = t.store.commits.length;
      await press(t, "UGAU", "request_accept", "slack-V1");
      assert.deepEqual(t.called("chat.postMessage").at(-1), { channel: "UGAU", text: REQUEST_CLOSED });
      assert.equal(t.store.commits.length, before);
    });
  }

  it("changes nothing when it was passed on, or has no date", async () => {
    const t = await asked();
    const commits = t.store.commits.length;
    t.store.patch("inbox/slack-V1", { assignees: ["shrishti"] });
    await press(t, "UGAU", "request_accept", "slack-V1");
    assert.equal(t.called("chat.postMessage").at(-1).text, "This task is now with Shrishti Sample.");
    t.store.patch("inbox/slack-V1", { assignees: ["gaurav"], dueDate: null });
    await press(t, "UGAU", "request_accept", "slack-V1");
    assert.equal(t.called("chat.postMessage").at(-1).text, "This request has no due date. Add one in HQ first.");
    assert.equal(t.store.commits.length, commits);
  });
});

describe("Start", () => {
  it("moves the task to Doing and updates the message", async () => {
    const t = setup();
    given(t);
    await press(t, "UMAY", "task_start", "t1");
    assert.equal(t.store.data("tasks/t1").lane, "doing");
    const [update] = t.called("chat.update");
    assert.deepEqual([update.channel, update.ts], [DM, TS]);
    assert.equal(update.text, "New task from Shrishti: Sample banner");
    assert.deepEqual(buttons(update), ["Done", "I'm stuck"]);
  });

  it("writes nothing when already doing, but updates the message", async () => {
    const t = setup();
    given(t, { lane: "doing" });
    await press(t, "UMAY", "task_start", "t1");
    assert.equal(t.store.commits.length, 0);
    assert.deepEqual(buttons(t.called("chat.update")[0]), ["Done", "I'm stuck"]);
  });

  it("does not let an assigner act on someone else's task", async () => {
    const text = "This task is now with Mayank Sample.";
    for (const user of ["UABHAY", "UHARI", "USHRI"]) {
      const t = setup();
      given(t);
      await press(t, user, "task_start", "t1");
      assert.deepEqual(t.calls, [{ method: "chat.postMessage", body: { channel: user, text } }]);
      for (const action of ["task_done", "task_stuck"]) {
        await press(t, user, action, "t1");
        assert.equal(t.called("views.update").at(-1).view.blocks[0].text.text, text);
      }
      assert.deepEqual(await (await done(t, user, PROOF)).json(), errors({ link: text }));
      assert.deepEqual(await (await stuck(t, user, "no photos")).json(), errors({ line: text }));
      await t.settle();
      assert.equal(t.store.commits.length, 0);
    }
  });

  const refused: [string, object | null, string][] = [
    ["reassigned", { ownerId: "gaurav" }, "This task is now with Gaurav Sample."],
    ["given to someone not in Slack", { ownerId: "someone-else" }, "This task is now with someone else."],
    ["done", { status: "done", lane: "done" }, CLOSED],
    ["dropped", { status: "done", lane: "done", dropped: true }, CLOSED],
    ["gone", null, CLOSED],
  ];
  for (const [name, fields, text] of refused) {
    it(`changes nothing when the task was ${name}`, async () => {
      const t = setup();
      if (fields) given(t, fields);
      await press(t, "UMAY", "task_start", "t1");
      assert.deepEqual(t.calls, [{ method: "chat.postMessage", body: { channel: "UMAY", text } }]);
      assert.equal(t.store.commits.length, 0);
    });
  }

  it("reads again when the task changed meanwhile", async () => {
    const t = setup();
    given(t);
    t.store.meanwhile = () => t.store.patch("tasks/t1", { title: "New name" });
    await press(t, "UMAY", "task_start", "t1");
    assert.equal(t.store.data("tasks/t1").lane, "doing");
    assert.equal(t.called("chat.update")[0].text, "New task from Shrishti: New name");
  });

  it("gives up after a second conflict", async () => {
    const t = setup();
    given(t);
    let tries = 0;
    t.store.commit = async () => (tries++, "conflict");
    await press(t, "UMAY", "task_start", "t1");
    assert.equal(tries, 2);
    assert.deepEqual(t.calls, [{ method: "chat.postMessage", body: { channel: "UMAY", text: CHANGED } }]);
  });

  it("says when HQ did not answer", async () => {
    const t = setup();
    t.store.down = true;
    await press(t, "UMAY", "task_start", "t1");
    assert.equal(t.called("chat.postMessage")[0].text, "HQ did not answer. Try again in a minute.");
  });

  it("logs only a label and the kind of error", async () => {
    const t = setup();
    given(t);
    t.failing.add("chat.update");
    await press(t, "UMAY", "task_start", "t1");
    assert.deepEqual(logged, ["task_start: SlackError (channel_not_found)"]);
  });

  it("ignores a button it does not know", async () => {
    const t = setup();
    await press(t, "UMAY", "other", "t1");
    await press(t, "UMAY", "task_start", "../inbox/x");
    assert.equal(t.calls.length + t.store.reads, 0);
  });
});

describe("Done", () => {
  it("opens the form before reading HQ, then adds the folder", async () => {
    const t = setup();
    given(t);
    t.store.put("config/proofFolders", { folders: { skybox: { mayank: FOLDER } } });
    const slack = t.deps.slack;
    t.deps.slack = (method, body) => {
      if (method === "views.open") assert.equal(t.store.reads, 0);
      return slack(method, body);
    };
    await press(t, "UMAY", "task_done", "t1", "New task from Shrishti: Ads &amp; photos: final");
    const [{ view }] = t.called("views.open");
    assert.equal(view.blocks[0].text.text, "Ads & photos: final");
    assert.deepEqual(JSON.parse(view.private_metadata), { id: "t1", channel: DM, ts: TS });
    const [update] = t.called("views.update");
    assert.equal(update.view_id, "V-opened");
    assert.ok(JSON.stringify(update.view).includes(FOLDER));
    assert.equal(update.view.private_metadata, view.private_metadata);
  });

  it("uses a neutral heading when the message has no title", async () => {
    const t = setup();
    given(t);
    await press(t, "UMAY", "task_done", "t1", "");
    assert.equal(t.called("views.open")[0].view.blocks[0].text.text, "Your task");
  });

  it("leaves the form as it is when the folder is missing or cannot be read", async () => {
    const t = setup();
    given(t);
    await press(t, "UMAY", "task_done", "t1");
    t.store.broken.add("config/proofFolders");
    await press(t, "UMAY", "task_done", "t1");
    assert.deepEqual(t.calls.map((call) => call.method), ["views.open", "views.open"]);
  });

  it("turns the form into a notice when the task is closed or reassigned", async () => {
    const t = setup();
    for (const [fields, text] of [
      [{ status: "done" }, CLOSED],
      [{ ownerId: "gaurav" }, "This task is now with Gaurav Sample."],
    ] as const) {
      given(t, fields);
      for (const action of ["task_done", "task_stuck"]) {
        await press(t, "UMAY", action, "t1");
        const { view } = t.called("views.update").at(-1);
        assert.equal(view.blocks[0].text.text, text);
        assert.ok(!("submit" in view));
      }
    }
    assert.equal(t.called("views.update").length, 4);
    assert.equal(t.store.commits.length, 0);
  });

  it("saves the proof, closes the task and updates the message", async () => {
    const t = setup();
    given(t);
    assert.deepEqual(await (await done(t, "UMAY", PROOF)).json(), CLEAR);
    await t.settle();
    const saved = t.store.data("tasks/t1");
    assert.deepEqual([saved.status, saved.proofId, saved.checker], ["done", "slack-V1", "shrishti"]);
    assert.equal(t.store.data("attachments/slack-V1").url, PROOF);
    const [update] = t.called("chat.update");
    assert.deepEqual([update.channel, update.ts], [DM, TS]);
    assert.deepEqual(buttons(update), []);
    assert.ok(JSON.stringify(update.blocks).includes("This task is done."));
  });

  it("lets the timer send the task again when it is reopened, once", async () => {
    const t = setup();
    given(t);
    t.store.put("slackState/sync", { start: "2026-12-01T00:00:00.000Z", from: "2026-12-01T00:00:00.000Z", owners: { t1: "mayank" } });
    t.clock.now = new Date("2026-12-29T04:10:00.000Z");
    await done(t, "UMAY", PROOF);
    await t.settle();
    assert.equal(t.called("chat.update")[0].text, "New task from Shrishti: Sample banner");
    assert.deepEqual(t.store.data("slackTasks/t1"), {
      ownerId: "mayank", giverName: "Shrishti Sample", claimedAt: "1970-01-01T00:00:00.000Z", channel: null, ts: null, tries: 0,
    });
    assert.equal(await syncFromHq(t.deps), 0);
    assert.equal(t.called("chat.postMessage").length, 0);

    t.store.patch("tasks/t1", { status: "open", lane: "todo", proofId: null, updatedAt: "2026-12-29T04:12:00.000Z" });
    t.clock.now = new Date("2026-12-29T04:15:00.000Z");
    assert.equal(await syncFromHq(t.deps), 1);
    t.clock.now = new Date("2026-12-29T04:20:00.000Z");
    assert.equal(await syncFromHq(t.deps), 0);
    assert.deepEqual(t.called("chat.postMessage").map(buttons), [["Start", "Done", "I'm stuck"]]);
  });

  it("is saved even when the message cannot be updated or released", async () => {
    const t = setup();
    given(t);
    t.failing.add("chat.update");
    const commit = t.store.commit.bind(t.store);
    t.store.commit = async (writes) => (writes[0].path.startsWith("slackTasks/") ? "conflict" : commit(writes));
    assert.deepEqual(await (await done(t, "UMAY", PROOF)).json(), CLEAR);
    await t.settle();
    assert.equal(t.store.data("tasks/t1").status, "done");
    assert.equal(t.called("chat.postMessage").length, 0);
    assert.deepEqual(logged, ["record message: StoreDown (not recorded)", "task_done: SlackError (channel_not_found)"]);
  });

  it("leaves the record of a new owner's message alone", async () => {
    const t = setup();
    given(t);
    await done(t, "UMAY", PROOF);
    t.store.patch("slackTasks/t1", { ownerId: "gaurav", ts: "1900000000.000001" });
    await t.settle();
    assert.equal(t.store.data("slackTasks/t1").ts, "1900000000.000001");
  });

  it("releases the message even when Slack does not update it", async () => {
    const t = setup();
    given(t);
    t.failing.add("chat.update");
    await done(t, "UMAY", PROOF);
    await t.settle();
    assert.equal(t.store.data("slackTasks/t1").ts, null);
  });

  it("sends nothing when Create is pressed again after the task was finished", async () => {
    const t = setup();
    await create(t, "UHARI");
    await t.settle();
    const meta = JSON.stringify({ id: "slack-V1", channel: DM, ts: TS });
    await submit(t, "UMAY", "task_done", { link: { value: { value: PROOF } } }, meta, "V2");
    await t.settle();
    assert.deepEqual(await (await create(t, "UHARI")).json(), CLEAR);
    await t.settle();
    assert.equal(t.called("chat.postMessage").length, 1);
  });

  it("refuses a bad link", async () => {
    const t = setup();
    given(t);
    for (const link of ["finished", "http://example.com/a"]) {
      assert.deepEqual(await (await done(t, "UMAY", link)).json(), errors({ link: "Paste a full https link to the finished work." }));
    }
    assert.equal(t.store.commits.length, 0);
  });

  it("checks again on submit", async () => {
    const t = setup();
    given(t, { ownerId: "gaurav" });
    assert.deepEqual(await (await done(t, "UMAY", PROOF)).json(), errors({ link: "This task is now with Gaurav Sample." }));
    given(t, { status: "done", proofId: "other" });
    assert.deepEqual(await (await done(t, "UMAY", PROOF)).json(), errors({ link: CLOSED }));
    assert.equal(t.store.commits.length, 0);
  });

  it("succeeds once when submitted again, or twice at once", async () => {
    const t = setup();
    given(t);
    const answers = await Promise.all([done(t, "UMAY", PROOF), done(t, "UMAY", PROOF)]);
    answers.push(await done(t, "UMAY", PROOF));
    for (const answer of answers) assert.deepEqual(await answer.json(), CLEAR);
    assert.equal(t.store.commits.filter(([write]) => write.path === "attachments/slack-V1").length, 1);
  });

  it("says when the task changed meanwhile", async () => {
    const t = setup();
    given(t);
    t.store.meanwhile = () => t.store.patch("tasks/t1", { title: "New name" });
    assert.deepEqual(await (await done(t, "UMAY", PROOF)).json(), errors({ link: CHANGED }));
    assert.equal(t.store.data("attachments/slack-V1"), undefined);
  });

  it("keeps the form open when HQ is down", async () => {
    const t = setup();
    given(t);
    t.store.down = true;
    const text = "HQ did not answer, so this may not be saved. Press Mark done again.";
    assert.deepEqual(await (await done(t, "UMAY", PROOF)).json(), errors({ link: text }));
  });

  it("refuses a form that does not say which task it is for", async () => {
    const t = setup();
    for (const meta of ["", "{}", JSON.stringify({ id: "a/b", channel: DM, ts: TS })]) {
      assert.deepEqual(await (await done(t, "UMAY", PROOF, meta)).json(), errors({ link: "Close this form and press the button again." }));
    }
    assert.equal(t.store.reads, 0);
  });
});

describe("I'm stuck", () => {
  it("opens its form with the task named", async () => {
    const t = setup();
    given(t);
    await press(t, "UMAY", "task_stuck", "t1");
    const [{ view }] = t.called("views.open");
    assert.equal(view.callback_id, "task_stuck");
    assert.equal(view.blocks[0].text.text, "Sample banner");
    assert.equal(t.called("views.update").length, 0);
  });

  it("tells whoever gave the task, logs it and leaves the task alone", async () => {
    const t = setup();
    given(t, { title: "Ads & <photos>" });
    assert.deepEqual(await (await stuck(t, "UMAY", "need x < y from @studio")).json(), CLEAR);
    await t.settle();
    assert.deepEqual(t.calls, [{
      method: "chat.postMessage",
      body: { channel: "USHRI", text: "Mayank Sample is stuck on Ads &amp; &lt;photos&gt;: need x &lt; y from studio" },
    }]);
    assert.deepEqual(t.store.data("tasks/t1"), task({ title: "Ads & <photos>" }));
    const events = t.store.paths("tasks/t1/history/").map((path) => t.store.data(path).summary);
    assert.deepEqual(events, ["Gave", "Stuck: need x < y from studio"]);
  });

  const receivers: [string, string | null, string, string][] = [
    ["Abhay when he signed as founder", "founder", "UMAY", "UABHAY"],
    ["Hari Om when the giver is unknown", null, "UMAY", "UHARI"],
    ["Hari Om when the giver is not in Slack", "admin", "UMAY", "UHARI"],
    ["Hari Om when they gave it to themselves", "mayank", "UMAY", "UHARI"],
    ["Abhay when Hari Om is stuck on his own task", "hari-om", "UHARI", "UABHAY"],
  ];
  for (const [name, giver, user, receiver] of receivers) {
    it(`tells ${name}`, async () => {
      const t = setup();
      given(t, { ownerId: config.people[user].id });
      if (giver) t.store.patch("tasks/t1/history/t1-created", { personId: giver });
      else t.store.docs.delete("tasks/t1/history/t1-created");
      await stuck(t, user, "no photos");
      await t.settle();
      assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), [receiver]);
    });
  }

  /** Shrishti asked for this one, and Mayank accepted it. */
  function acceptedTask(t: Setup) {
    given(t, { inboxId: "r1" });
    t.store.docs.delete("tasks/t1/history/t1-created");
    t.store.put("inbox/r1", { raisedBy: "shrishti", status: "picked_up", taskId: "t1" });
  }

  it("tells whoever asked, when the task began as a request", async () => {
    const t = setup();
    acceptedTask(t);
    await stuck(t, "UMAY", "no photos");
    await t.settle();
    assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), ["USHRI"]);
  });

  it("still logs it and tells Hari Om when the request is missing or cannot be read", async () => {
    for (const spoil of [
      (t: Setup) => void t.store.docs.delete("inbox/r1"),
      (t: Setup) => void t.store.broken.add("inbox/r1"),
    ]) {
      const t = setup();
      acceptedTask(t);
      spoil(t);
      assert.deepEqual(await (await stuck(t, "UMAY", "no photos")).json(), CLEAR);
      await t.settle();
      assert.equal(t.store.paths("tasks/t1/history/").length, 1);
      assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), ["UHARI"]);
    }
  });

  it("tells the person when the note could not be sent", async () => {
    const t = setup();
    given(t);
    t.failingOnce.add("chat.postMessage");
    assert.deepEqual(await (await stuck(t, "UMAY", "no photos")).json(), CLEAR);
    await t.settle();
    const text = "Saved in HQ, but the message to Shrishti Sample was not sent. Tell them yourself.";
    assert.deepEqual(t.called("chat.postMessage").at(-1), { channel: "UMAY", text });
    assert.deepEqual(logged, ["task_stuck: SlackError (channel_not_found)"]);
  });

  it("tells the person when there is nobody to send it to", async () => {
    const t = setup();
    given(t);
    t.deps.config = { ...config, people: { UMAY: config.people.UMAY } };
    await stuck(t, "UMAY", "no photos");
    await t.settle();
    const text = "Saved in HQ, but nobody was told. Tell someone yourself.";
    assert.deepEqual(t.calls, [{ method: "chat.postMessage", body: { channel: "UMAY", text } }]);
  });

  it("answers without waiting for a slow request read", async () => {
    const t = setup();
    acceptedTask(t);
    const get = t.store.get.bind(t.store);
    let release = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    t.store.get = async (path) => {
      if (path === "inbox/r1") await slow;
      return get(path);
    };
    assert.deepEqual(await (await stuck(t, "UMAY", "no photos")).json(), CLEAR);
    assert.equal(t.calls.length, 0);
    release();
    await t.settle();
    assert.deepEqual(t.called("chat.postMessage").map((body) => body.channel), ["USHRI"]);
  });

  it("does not read the request when the giver is known", async () => {
    const t = setup();
    given(t, { inboxId: "r1" });
    t.store.broken.add("inbox/r1");
    await stuck(t, "UMAY", "no photos");
    await t.settle();
    // A read that failed would be logged.
    assert.deepEqual(logged, []);
  });

  it("logs and sends once when two submits race", async () => {
    const t = setup();
    given(t);
    const answers = await Promise.all([stuck(t, "UMAY", "no photos"), stuck(t, "UMAY", "no photos")]);
    for (const answer of answers) assert.deepEqual(await answer.json(), CLEAR);
    await t.settle();
    assert.equal(t.called("chat.postMessage").length, 1);
    assert.equal(t.store.paths("tasks/t1/history/").length, 2);
  });

  it("keeps the first note, and says so, when it was edited and sent again", async () => {
    const t = setup();
    given(t);
    await stuck(t, "UMAY", "no photos");
    await t.settle();
    // The task can be closed by then.
    t.store.patch("tasks/t1", { status: "done" });
    const text = "Your first note was already saved. To add more, close this form and press I'm stuck again.";
    assert.deepEqual(await (await stuck(t, "UMAY", "no video")).json(), errors({ line: text }));
    await t.settle();
    assert.equal(t.called("chat.postMessage").length, 1);
    assert.equal(t.store.data("tasks/t1/history/t1-stuck-V1").summary, "Stuck: no photos");
  });

  it("does not say it was sent when nothing was logged", async () => {
    const t = setup();
    given(t);
    t.store.commit = async () => "conflict";
    const answer: any = await (await stuck(t, "UMAY", "no photos")).json();
    assert.equal(answer.response_action, "errors");
    await t.settle();
    assert.equal(t.calls.length, 0);
  });

  it("needs a line, an open task and the right person", async () => {
    const t = setup();
    given(t);
    assert.deepEqual(await (await stuck(t, "UMAY", " @ ")).json(), errors({ line: "Say what is stopping you." }));
    assert.deepEqual(await (await stuck(t, "UGAU", "no photos")).json(), errors({ line: "This task is now with Mayank Sample." }));
    given(t, { status: "done" });
    assert.deepEqual(await (await stuck(t, "UMAY", "no photos")).json(), errors({ line: CLOSED }));
    t.store.down = true;
    assert.deepEqual(await (await stuck(t, "UMAY", "no photos")).json(), errors({ line: SEND_AGAIN }));
    await t.settle();
    assert.equal(t.calls.length + t.store.commits.length, 0);
  });
});

describe("the Worker", () => {
  const context = { waitUntil: () => {} };
  const env = {
    SLACK_SIGNING_SECRET: "test-secret",
    SLACK_BOT_TOKEN: "test-token",
    GOOGLE_KEY: JSON.stringify(config.google),
    SLACK_TEAM: JSON.stringify({ team: config.team, people: config.people }),
  };
  const get = (path: string) => new Request(`https://worker.example.com${path}`);
  const post = (path: string) => new Request(`https://worker.example.com${path}`, { method: "POST", body: "x" });

  it("reports the names of missing secrets, never their values", async () => {
    assert.deepEqual(await (await worker.fetch(get("/health"), env, context)).json(), { ok: true, missing: [] });
    const answer = await worker.fetch(get("/health"), { ...env, GOOGLE_KEY: "broken-key-text" }, context);
    assert.deepEqual(await answer.json(), { ok: false, missing: ["GOOGLE_KEY"] });
  });

  it("answers 503 to Slack while a secret is missing", async () => {
    for (const path of ["/slack/command", "/slack/interact"]) {
      assert.equal((await worker.fetch(post(path), { ...env, SLACK_TEAM: undefined }, context)).status, 503);
    }
  });

  it("checks the signature once it is set up", async () => {
    assert.equal((await worker.fetch(post("/slack/command"), env, context)).status, 401);
  });

  it("knows no other path", async () => {
    for (const request of [get("/"), get("/slack/command"), post("/slack/other"), post("/health")]) {
      assert.equal((await worker.fetch(request, env, context)).status, 404);
    }
  });
});
