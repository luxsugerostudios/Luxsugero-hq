import assert from "node:assert/strict";
import test from "node:test";
import { LEAVERS, leaverName, withoutLeavers } from "./leavers.ts";
import { ORG } from "./orbit.ts";
import { buildPublicSnapshot } from "./publicSnapshot.ts";
import { TEAM } from "./team.ts";
import type { Person, Task } from "./types.ts";

const person = (id: string, name: string): Person => ({ id, name, role: "", order: 1 });
const task = (id: string, ownerId: string, status: "open" | "done"): Task => ({
  id, title: `Task ${id}`, ownerId, status, givenDate: "2026-12-28", dueDate: null,
  closedAt: status === "done" ? "2026-12-28T06:00:00.000Z" : null, lane: null, longTerm: false,
  flagAfterDays: null, note: "", brand: null, inboxId: null,
  createdAt: "2026-12-28T04:30:00.000Z", updatedAt: "2026-12-28T04:30:00.000Z",
});
const data = {
  people: [person("debo", "Debo"), person("mayank", "Mayank")],
  tasks: [task("a", "debo", "open"), task("b", "debo", "done"), task("c", "mayank", "open")],
};

test("leavers drop off the roster and their open tasks need an owner", () => {
  const clean = withoutLeavers(data);
  assert.deepEqual(clean.people.map((row) => row.id), ["mayank"]);
  assert.deepEqual(clean.tasks.map((row) => row.ownerId), ["unassigned", "debo", "mayank"]);
  assert.equal(data.tasks[0].ownerId, "debo");
});

test("leavers are not in the org chart or the auto-balance team", () => {
  for (const id of Object.keys(LEAVERS)) {
    assert.equal(ORG.some((seat) => seat.id === id), false, id);
    assert.equal(TEAM.some((profile) => profile.id === id), false, id);
  }
  assert.equal(leaverName("constructor"), undefined);
});

test("the public page credits finished work but drops leavers from the crew", () => {
  const snapshot = buildPublicSnapshot({ ...data, agents: [], brands: [], pipelines: [], today: "2026-12-28" });
  assert.equal(snapshot.crew.some((row) => row.name === "Debo"), false);
  assert.equal(snapshot.tasks.find((row) => row.title === "Task a")?.owner, "No owner");
  assert.equal(snapshot.tasks.find((row) => row.title === "Task b")?.owner, "Debo");
  assert.equal(snapshot.orbit.unowned, 1);
});
