import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildPlan, commitTo, applyRules, pathsToCheck } from "./push-data.mjs";

const root = join(import.meta.dirname, "..");

function readJson(path) {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

test("public seed plans the roster and anonymous skybox leads", () => {
  const { errors, ops } = buildPlan(readJson("seed/seed.json"));
  assert.deepEqual(errors, []);
  const count = (prefix) => ops.filter((op) => op.path.startsWith(prefix)).length;
  assert.equal(count("people/"), 7);
  assert.equal(count("tasks/"), 10);
  assert.equal(count("agents/"), 30);
  assert.equal(count("brands/"), 4);
  assert.equal(count("leads/"), 6);
  const owners = {};
  for (const op of ops.filter((op) => op.path.startsWith("tasks/"))) {
    owners[op.data.ownerId] = (owners[op.data.ownerId] ?? 0) + 1;
  }
  assert.deepEqual(owners, {
    everyone: 1,
    "hari-om": 1,
    intikhab: 1,
    shrishti: 1,
    unassigned: 6,
  });
  const pedro = ops.find((op) => op.path === "leads/SKY-PT-01");
  assert.equal(pedro.data.stage, "meet_booked");
  assert.equal(pedro.data.temperature, "hot");
  assert.equal(pedro.data.country, "PT");
  assert.equal("name" in pedro.data, false);
  assert.equal("source" in pedro.data, false);
});

test("public leads reject identity fields", () => {
  const { errors, ops } = buildPlan({
    leads: [
      {
        code: "SKY-PT-99",
        brand: "skybox",
        stage: "new",
        temperature: "cold",
        country: "PT",
        lastContactAt: "2026-11-15",
        name: "Hidden Person",
      },
    ],
  });
  assert.equal(ops.length, 0);
  assert.ok(errors.some((error) => error.includes("private.leads")));
});

test("public text rejects emails and prices", () => {
  const emailed = buildPlan({
    tasks: [{ id: "task-mail", title: "Write ada@example.com today" }],
  });
  assert.ok(emailed.errors.length > 0);
  const priced = buildPlan({
    brands: [
      {
        id: "stays",
        headlines: [
          { label: "Rate", value: "₹5000" },
          { label: "Deposits", value: "0" },
        ],
      },
    ],
  });
  assert.ok(priced.errors.length > 0);
});

test("tasks accept longTerm and flagAfterDays", () => {
  const ok = buildPlan({
    tasks: [
      {
        id: "task-long",
        title: "Keep the land file warm",
        longTerm: true,
        flagAfterDays: 7,
      },
    ],
  });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.ops[0].data.longTerm, true);
  assert.equal(ok.ops[0].data.flagAfterDays, 7);

  const cleared = buildPlan({
    tasks: [{ id: "task-long", longTerm: false, flagAfterDays: null }],
  });
  assert.deepEqual(cleared.errors, []);
  assert.equal(cleared.ops[0].data.longTerm, false);
  assert.equal(cleared.ops[0].data.flagAfterDays, null);

  const bad = buildPlan({
    tasks: [{ id: "task-long", flagAfterDays: "7", longTerm: "yes" }],
  });
  assert.ok(bad.errors.some((error) => error.includes("flagAfterDays")));
  assert.ok(bad.errors.some((error) => error.includes("longTerm")));
});

test("roles and inbox stay free of stray fields", () => {
  const { errors, ops } = buildPlan({
    roles: {
      admins: ["luxsugerostudios@gmail.com", ""],
      members: { PASTE_DEBO_GMAIL: "" },
    },
    inbox: [
      {
        id: "request-1",
        title: "Review the layout",
        details: "Pending set",
        raisedBy: "debo",
        assignees: ["hari-om", "HQ"],
        status: "new",
        brand: "skybox",
      },
    ],
    tasks: [
      {
        id: "task-noted",
        note: "Layouts are in",
        brand: "skybox",
        history: [
          {
            id: "hist-1",
            personId: "debo",
            action: "noted",
            summary: "Updated the note",
            at: "2026-11-16T04:30:00.000Z",
          },
        ],
      },
    ],
  });
  assert.deepEqual(errors, []);
  assert.equal(ops.find((op) => op.path === "config/roles").data.admins[0], "luxsugerostudios@gmail.com");
  assert.equal(ops.find((op) => op.path === "inbox/request-1").data.assignees[1], "HQ");
  assert.equal(ops.find((op) => op.path === "tasks/task-noted/history/hist-1").data.personId, "debo");
  const leaked = buildPlan({
    inbox: [
      {
        id: "request-2",
        title: "Ping",
        details: "write ada@example.com",
        raisedBy: "debo",
        assignees: ["HQ"],
        status: "new",
      },
    ],
  });
  assert.ok(leaked.errors.length > 0);
});

test("delete is explicit and partial updates stay small", () => {
  const { errors, ops } = buildPlan({
    tasks: [{ id: "task-gmail-slack", _delete: true }],
    agents: [{ id: "pm-skybox", focus: "Follow the warm pipeline", updatedAt: "2026-11-16T04:30:00.000Z" }],
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(ops[0], { kind: "delete", path: "tasks/task-gmail-slack" });
  assert.equal(ops[1].path, "agents/pm-skybox");
  assert.equal(ops[1].data.focus, "Follow the warm pipeline");
  assert.equal("name" in ops[1].data, false);
});

test("example private seed writes only the private path", () => {
  const { errors, ops } = buildPlan(readJson("seed/private.seed.example.json"));
  assert.deepEqual(errors, []);
  assert.equal(ops.length, 6);
  assert.ok(ops.every((op) => op.path.startsWith("private/vault/leads/")));
  assert.equal(ops[0].data.name, "Sample Contact A");
});

test("committed files do not reference the real private seed", () => {
  const text = readFileSync(join(root, "src/firebaseConfig.ts"), "utf8");
  assert.match(text, /projectId: "luxsugero-hq"/);
  assert.doesNotMatch(text, /YOUR_API_KEY/);
  const seed = readFileSync(join(root, "seed/seed.json"), "utf8");
  assert.doesNotMatch(seed, /@/);
  assert.doesNotMatch(seed, /[₹$€£]/);
  const gitignore = readFileSync(join(root, ".gitignore"), "utf8");
  assert.match(gitignore, /seed\/private\.seed\.json/);
  for (const file of walk(join(root, "src"))) {
    const source = readFileSync(file, "utf8");
    assert.equal(source.includes("private.seed"), false, file);
  }
});

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

test("the bot can file proof with a finished task", () => {
  const at = "2026-12-28T09:00:00.000Z";
  const link = { id: "proof-1", parentType: "task", parentId: "task-1", name: "Proof: post", url: "https://example.com/post/1", addedBy: "dept-content", addedAt: at };
  const done = { id: "task-1", status: "done", lane: "done", closedAt: at, doneBy: "dept-content", doneByKind: "agent", proofId: "proof-1", proofCheck: "pending", checker: "hari-om" };
  const { errors, ops } = buildPlan({ tasks: [done], attachments: [link] });
  assert.deepEqual(errors, []);
  assert.deepEqual(ops.map((op) => op.path).sort(), ["attachments/proof-1", "tasks/task-1"]);
  assert.equal(buildPlan({ attachments: [{ ...link, url: "http://example.com" }] }).errors.length, 1);
  assert.equal(buildPlan({ tasks: [{ ...done, proofId: "https://example.com/post/1" }] }).errors.length, 1);
});

/** Just enough of Firestore to run a real commit in memory. */
function fakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed));
  const snap = (ref) => ({ exists: docs.has(ref.path), ref, data: () => docs.get(ref.path) });
  const set = (ref, data) => docs.set(ref.path, { ...docs.get(ref.path), ...data });
  return {
    docs,
    doc: (path) => ({ path }),
    getAll: async (...refs) => refs.map(snap),
    batch: () => {
      const writes = [];
      return { set: (ref, data) => writes.push(() => set(ref, data)), delete: (ref) => writes.push(() => docs.delete(ref.path)), commit: async () => writes.forEach((write) => write()) };
    },
    runTransaction: async (run) => run({ get: async (ref) => snap(ref), set }),
  };
}

async function push(db, payload) {
  const { errors, ops } = buildPlan(payload);
  assert.deepEqual(errors, []);
  return commitTo(db, ops);
}

test("a task pushed as done without proof stays open, and the rest of the file is saved", async () => {
  const db = fakeDb({ "tasks/a": { status: "open" }, "tasks/b": { status: "done" } });
  const event = { id: "h1", personId: "gaurav", action: "status", summary: "Marked done", at: "2026-12-28T09:00:00.000Z" };
  const held = await push(db, {
    tasks: [{ id: "a", status: "done", history: [event] }, { id: "b", status: "done", note: "Old one" }, { id: "c", title: "New work", ownerId: "mayank", dueDate: "2027-01-04" }],
  });
  assert.equal(held.length, 1);
  assert.match(held[0], /tasks\/a was not closed: it has no proof/);
  assert.equal(db.docs.get("tasks/a").status, "open");
  assert.equal(db.docs.has("tasks/a/history/h1"), false);
  assert.equal(db.docs.get("tasks/b").note, "Old one");
  assert.equal(db.docs.get("tasks/c").title, "New work");
});

test("a task closes when its proof is in the same file or already in HQ", async () => {
  const link = { id: "p1", parentType: "task", parentId: "a", name: "Proof", url: "https://example.com/1", addedBy: "dept-content", addedAt: "2026-12-28T09:00:00.000Z" };
  const db = fakeDb({ "tasks/a": { status: "open" }, "tasks/b": { status: "open", proofId: "p0" }, "attachments/p0": {} });
  assert.deepEqual(await push(db, { attachments: [link], tasks: [{ id: "a", status: "done", proofId: "p1" }, { id: "b", status: "done" }] }), []);
  assert.equal(db.docs.get("tasks/a").status, "done");
  assert.equal(db.docs.get("tasks/b").status, "done");
});

test("the bot cannot approve itself, unpark an agent or erase the log", async () => {
  const action = { id: "x", actor: "pm-fh", kind: "write", summary: "Update Notion", status: "proposed" };
  for (const extra of [{ status: "approved" }, { approver: "founder" }, { alreadyDone: false }, { kind: "instruction" }]) {
    assert.ok(buildPlan({ actions: [{ ...action, ...extra }] }).errors.length > 0);
  }
  assert.ok(buildPlan({ actions: [{ id: "x", _delete: true }] }).errors.length > 0);
  assert.ok(buildPlan({ routines: [{ id: "r", name: "Sync", agentId: "hq-main", trigger: "9 AM", kinds: ["write"], instructions: "Sync", active: true }] }).errors.length > 0);
  const db = fakeDb({ "agents/pm-fh": { mode: "parked" } });
  assert.equal((await push(db, { agents: [{ id: "pm-fh", mode: "active", focus: "Plots" }] })).length, 1);
  assert.deepEqual(db.docs.get("agents/pm-fh"), { mode: "parked", focus: "Plots", id: "pm-fh" });
});

test("changing a routine sends it back for approval, and its work is flagged until then", async () => {
  const routine = { id: "r", name: "Sync", agentId: "hq-main", trigger: "9 AM", kinds: ["write"], instructions: "Sync tasks" };
  const run = (id) => ({ actions: [{ id, actor: "hq-main", kind: "write", summary: "Synced", status: "done", routineId: "r" }] });
  const db = fakeDb();
  await push(db, { routines: [routine] });
  db.docs.set("routines/r", { ...db.docs.get("routines/r"), approvedVersion: db.docs.get("routines/r").version, approvedBy: "founder", active: true });
  assert.deepEqual(await push(db, run("one")), []);
  assert.equal(db.docs.get("actions/one").status, "done");
  assert.equal(db.docs.get("actions/one").approver, "founder");
  assert.equal((await push(db, { routines: [{ ...routine, instructions: "Sync tasks and email clients" }], ...run("two") })).length, 1);
  assert.equal(db.docs.get("actions/two").status, "proposed");
  assert.equal(db.docs.get("actions/two").alreadyDone, true);
});

test("a new task without an owner or a date is saved and listed, and an existing one is not", () => {
  const ops = [
    { kind: "set", path: "tasks/new", data: { id: "new", title: "A", ownerId: "unassigned", status: "open" } },
    { kind: "set", path: "tasks/full", data: { id: "full", title: "B", ownerId: "mayank", dueDate: "2027-01-04", status: "open" } },
    { kind: "set", path: "tasks/old", data: { id: "old", note: "Update" } },
  ];
  const result = applyRules(ops, new Map([["tasks/old", { status: "open" }]]));
  assert.equal(result.ops.length, 3);
  assert.deepEqual(result.held, ["tasks/new was added without an owner or a due date: ask once where the task was given"]);
});

test("the bot cannot bring back a task a person closed as no longer needed", () => {
  const stored = new Map([["tasks/gone", { status: "done", dropped: true }]]);
  const row = { kind: "set", path: "tasks/gone", data: { id: "gone", status: "open", lane: "todo" } };
  const result = applyRules([row], stored);
  assert.deepEqual(result.ops, []);
  assert.match(result.held[0], /no longer needed/);
  assert.deepEqual(pathsToCheck([row]), ["tasks/gone"]);
  assert.match(buildPlan({ tasks: [{ id: "gone", dropped: false }] }).errors[0], /dropped is not allowed/);
});
