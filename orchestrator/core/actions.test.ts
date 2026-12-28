import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTION_KINDS, canApprove, decisionFields, doneWithoutProof, isRoutineApproved, recordReport, type Action, type Approver, type Report, type Routine } from "./actions.mjs";

const now = "2026-12-28T12:00:00.000Z";
const founder: Approver = { role: "founder", id: "founder" };
const senior: Approver = { role: "senior", id: "hari-om" };
const scoped: Approver = { role: "scoped", id: "shrishti", areas: ["skybox"] };
const claude: Approver = { role: "claude", id: "claude" };
const routine: Routine = {
  id: "r1", name: "Task sync", agentId: "hq-main", trigger: "9 AM", kinds: ["write", "finance"], instructions: "Sync tasks",
  version: "v1", approvedVersion: "v1", approvedBy: "founder", approvedAt: now, active: true, updatedAt: now,
};
const report = (patch: Partial<Report> = {}): Report => ({ id: "a1", actor: "hq-main", kind: "write", summary: "Update Notion", status: "proposed", ...patch });
const context = (patch = {}) => ({ parked: false, routine: null, now, ...patch });
const kindsFor = (who: Approver, brand: string | null = "skybox") => ACTION_KINDS.filter((kind) => canApprove(who, { kind, brand }));

test("each approver decides only what was agreed", () => {
  assert.deepEqual(kindsFor(founder), [...ACTION_KINDS]);
  assert.deepEqual(ACTION_KINDS.filter((kind) => !kindsFor(senior).includes(kind)), ["finance", "question", "instruction"]);
  assert.deepEqual(kindsFor(claude), ["internal_msg", "write"]);
  assert.deepEqual(kindsFor(scoped), ["internal_msg", "write", "script", "external_draft"]);
  assert.deepEqual(kindsFor(scoped, "fh"), []);
  assert.deepEqual(kindsFor(scoped, null), []);
  assert.equal(canApprove(null, { kind: "read", brand: null }), false);
});

test("free work is logged as done; new writes wait for a person", () => {
  assert.equal(recordReport(report({ kind: "read", status: "done" }), null, context()).write?.status, "done");
  const waiting = recordReport(report(), null, context());
  assert.equal(waiting.write?.status, "proposed");
  assert.equal(waiting.write?.approver, null);
});

test("work done without approval is kept, flagged and queued", () => {
  const result = recordReport(report({ status: "done", result: "Page updated" }), null, context());
  assert.equal(result.write?.status, "proposed");
  assert.equal(result.write?.alreadyDone, true);
  assert.equal(result.write?.result, "Page updated");
  assert.match(result.warning ?? "", /without approval/);
});

test("an approved routine covers its own writes and nothing more", () => {
  const run = (patch: Partial<Report>, r: Partial<Routine> = {}, parked = false) =>
    recordReport(report({ status: "done", routineId: "r1", ...patch }), null, context({ routine: { ...routine, ...r }, parked })).write;
  assert.equal(run({})?.status, "done");
  assert.equal(run({})?.approver, "founder");
  assert.equal(run({ kind: "finance" })?.alreadyDone, true);
  assert.equal(run({ kind: "script" })?.alreadyDone, true);
  assert.equal(run({ actor: "pm-fh" })?.alreadyDone, true);
  assert.equal(run({}, { version: "v2" })?.alreadyDone, true);
  assert.equal(run({}, { active: false })?.alreadyDone, true);
  assert.equal(run({}, {}, true)?.alreadyDone, true);
  assert.equal(isRoutineApproved({ active: true, version: "", approvedVersion: "" }), false);
});

test("a parked agent's work is flagged even when it is normally free", () => {
  assert.equal(recordReport(report({ kind: "read", status: "done" }), null, context({ parked: true })).write?.alreadyDone, true);
});

test("approved work can be finished; rejected or expired work comes back to the queue", () => {
  const stored = recordReport(report(), null, context()).write as Action;
  const approved = { ...stored, ...decisionFields(senior, "approved", " ", now) };
  assert.equal(approved.note, null);
  assert.deepEqual(recordReport({ id: "a1", status: "done", result: "ok" }, approved, context()).write, { status: "done", result: "ok", proofUrl: null, updatedAt: now });
  for (const status of ["proposed", "rejected", "expired"] as const) {
    const again = recordReport({ id: "a1", status: "done" }, { ...stored, status }, context());
    assert.equal(again.write?.status, "proposed");
    assert.equal(again.write?.alreadyDone, true);
  }
  assert.equal(recordReport({ id: "a1", status: "done" }, { ...stored, status: "done" }, context()).write, null);
});

test("a proposal cannot be reworded after it is in the log", () => {
  const stored = recordReport(report(), null, context()).write as Action;
  assert.equal(recordReport(report({ summary: "Something else" }), { ...stored, status: "approved" }, context()).write, null);
});

test("finance, HR and founder messages are private", () => {
  const isPrivate = (kind: Report["kind"]) => recordReport(report({ kind }), null, context()).write?.private;
  assert.equal(isPrivate("finance"), true);
  assert.equal(isPrivate("hr"), true);
  assert.equal(isPrivate("write"), false);
});

test("a task closes only with proof that exists", () => {
  const has = (id: string) => id === "p1";
  assert.equal(doneWithoutProof({ status: "done" }, { status: "open" }, has), "it has no proof");
  assert.equal(doneWithoutProof({ status: "done", proofId: "nope" }, null, has), "its proof is not in attachments");
  assert.equal(doneWithoutProof({ status: "done", proofId: "p1" }, null, has), null);
  assert.equal(doneWithoutProof({ status: "done" }, { status: "done" }, has), null);
  assert.equal(doneWithoutProof({ status: "open" }, null, has), null);
});
