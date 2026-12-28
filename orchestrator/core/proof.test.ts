import assert from "node:assert/strict";
import test from "node:test";
import { cleanFolderMap, completionFields, folderFor, formatFolderLines, laneFields, parseFolderLines, pickChecker } from "./proof.ts";

const NOW = "2026-12-28T09:00:00.000Z";
const EARLIER = "2026-12-20T09:00:00.000Z";
const A = "https://drive.google.com/drive/folders/aaaaaaaaaaaaaaa";
const B = "https://drive.google.com/drive/folders/bbbbbbbbbbbbbbb";
const base = { agentIds: ["dept-content"], noOwnerIds: ["unassigned", "everyone"], proofId: "p1", checker: "hari-om", now: NOW, actorId: "founder" };

test("finishing records the owner as the doer, not whoever pressed the button", () => {
  const done = completionFields({ ...base, task: { ownerId: "debo", startedAt: null } });
  assert.deepEqual(done, {
    status: "done", lane: "done", closedAt: NOW, updatedAt: NOW,
    doneBy: "debo", doneByKind: "person", proofId: "p1", proofCheck: "pending", checker: "hari-om",
  });
});

test("agents are recorded as agents, and unowned tasks go to whoever finished them", () => {
  assert.equal(completionFields({ ...base, task: { ownerId: "dept-content", startedAt: null } }).doneByKind, "agent");
  assert.equal(completionFields({ ...base, task: { ownerId: "unassigned", startedAt: null } }).doneBy, "founder");
});

test("the first move to Doing sets the start, and later moves keep it", () => {
  assert.equal(laneFields({ ownerId: "debo", startedAt: null }, "doing", NOW).startedAt, NOW);
  assert.equal(laneFields({ ownerId: "debo", startedAt: null }, "waiting", NOW).startedAt, null);
  assert.equal(laneFields({ ownerId: "debo", startedAt: EARLIER }, "doing", NOW).startedAt, EARLIER);
});

test("reopening clears the finish and its proof", () => {
  const open = laneFields({ ownerId: "debo", startedAt: EARLIER }, "todo", NOW);
  assert.equal(open.status, "open");
  for (const key of ["closedAt", "doneBy", "doneByKind", "proofId", "proofCheck", "checker"] as const) assert.equal(open[key], null);
});

test("the checker is the assigner, then the head, then operations, and never the doer", () => {
  const rule = { fallback: "hari-om", last: "abhay" };
  assert.equal(pickChecker({ ...rule, doneBy: "mayank", assignedBy: "shrishti", heads: ["shrishti"] }), "shrishti");
  assert.equal(pickChecker({ ...rule, doneBy: "mayank", assignedBy: null, heads: ["shrishti"] }), "shrishti");
  assert.equal(pickChecker({ ...rule, doneBy: "debo", assignedBy: "debo", heads: ["debo"] }), "hari-om");
  assert.equal(pickChecker({ ...rule, doneBy: "hari-om", assignedBy: "hari-om", heads: ["hari-om"] }), "abhay");
});

test("folders fall back from person to brand to company to none", () => {
  const map = { fh: { gaurav: A, "*": B }, company: { debo: A } };
  assert.equal(folderFor(map, "fh", "gaurav"), A);
  assert.equal(folderFor(map, "fh", "intikhab"), B);
  assert.equal(folderFor(map, null, "debo"), A);
  assert.equal(folderFor(map, "stays", "debo"), A);
  assert.equal(folderFor(map, "stays", "gaurav"), null);
  assert.equal(folderFor({ fh: { debo: "javascript:alert(1)" } }, "fh", "debo"), null);
});

test("folder lines round-trip and bad lines are named", () => {
  const { map, errors } = parseFolderLines(`fh/gaurav ${A}\n\nfh/* ${B}\r\ncompany/hari-om ${A}`, ["fh", "skybox"]);
  assert.deepEqual(errors, []);
  assert.deepEqual(parseFolderLines(formatFolderLines(map), ["fh"]).map, map);
  const bad = parseFolderLines(`nope/debo ${A}\nfh/debo https://example.com/x\njust text`, ["fh"]);
  assert.equal(bad.errors.length, 3);
  assert.deepEqual(bad.map, {});
});

test("a stored map drops anything that is not a Drive folder", () => {
  assert.deepEqual(cleanFolderMap({ fh: { debo: A, x: "http://evil.test" }, junk: 4 }), { fh: { debo: A } });
  assert.deepEqual(cleanFolderMap(null), {});
});
