import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../slack-app/src/store.ts";

const PROJECT = "demo-luxsugero";
const HOST = "http://127.0.0.1:8080";
// With a base URL the store skips Google sign-in, so no key is needed.
const store = new Store({ client_email: "", private_key: "", project_id: PROJECT }, fetch, `${HOST}/v1`);

beforeEach(async () => {
  const url = `${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`;
  const response = await fetch(url, { method: "DELETE" });
  assert.ok(response.ok);
});

const task = (status) => ({ status, title: "Layout", dueDate: null });

test("a commit saves every write, and reads return them", async () => {
  const set = { ...task("open"), n: 2, list: ["a"], map: { ok: true } };
  assert.equal(await store.commit([{ path: "tasks/a", set, mustExist: false }]), "ok");
  assert.equal(await store.commit([{ path: "tasks/a", patch: { title: "New" }, mustExist: true }]), "ok");
  const saved = await store.get("tasks/a");
  assert.deepEqual(saved.data, { ...set, title: "New" });
  assert.deepEqual(await store.getMany(["tasks/none", "tasks/a"]), [null, saved]);
  assert.equal(await store.get("tasks/none"), null);
});

test("creating an existing document conflicts and changes nothing", async () => {
  await store.commit([{ path: "tasks/a", set: task("open") }]);
  const result = await store.commit([
    { path: "tasks/b", set: task("open") },
    { path: "tasks/a", set: task("done"), mustExist: false },
  ]);
  assert.equal(result, "conflict");
  assert.equal((await store.get("tasks/a")).data.status, "open");
  assert.equal(await store.get("tasks/b"), null);
});

test("a stale version conflicts and changes nothing", async () => {
  await store.commit([{ path: "tasks/a", set: task("open") }]);
  const { version } = await store.get("tasks/a");
  assert.equal(await store.commit([{ path: "tasks/a", patch: { title: "First" }, version }]), "ok");
  const result = await store.commit([
    { path: "tasks/b", set: task("open") },
    { path: "tasks/a", patch: { title: "Second" }, version },
  ]);
  assert.equal(result, "conflict");
  assert.equal((await store.get("tasks/a")).data.title, "First");
  assert.equal(await store.get("tasks/b"), null);
});

test("changing a missing document conflicts", async () => {
  assert.equal(await store.commit([{ path: "tasks/gone", patch: { title: "x" }, mustExist: true }]), "conflict");
  assert.equal(await store.get("tasks/gone"), null);
});

test("changing a document that was removed since it was read conflicts", async () => {
  await store.commit([{ path: "tasks/a", set: task("open") }]);
  const { version } = await store.get("tasks/a");
  assert.equal(await store.commit([{ path: "tasks/a", remove: true }]), "ok");
  assert.equal(await store.commit([{ path: "tasks/a", patch: { title: "x" }, version }]), "conflict");
  assert.equal(await store.get("tasks/a"), null);
});

test("a query finds old records only by a field they have", async () => {
  await store.commit([
    { path: "slackState/old", set: { at: "2026-01-01" } },
    { path: "slackState/new", set: { at: "2026-12-01" } },
    { path: "slackState/sync", set: { from: "2026-01-01" } },
  ]);
  const old = await store.query("slackState", [["at", "LESS_THAN", "2026-06-01"]], "at", 10);
  assert.deepEqual(old.map((row) => row.id), ["old"]);
});

test("a query returns only open tasks, and reaches history", async () => {
  await store.commit([
    { path: "tasks/a", set: task("open") },
    { path: "tasks/b", set: task("done") },
    { path: "tasks/a/history/h1", set: { at: "2026-01-01" } },
  ]);
  const open = await store.query("tasks", [["status", "EQUAL", "open"]]);
  assert.deepEqual(open.map((row) => row.id), ["a"]);
  const history = await store.query("tasks/a/history", [], "at", 1);
  assert.deepEqual(history.map((row) => row.id), ["h1"]);
});
