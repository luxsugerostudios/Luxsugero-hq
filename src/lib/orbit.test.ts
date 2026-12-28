import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { Action } from "../../orchestrator/core/actions.mjs";
import { agentState, agentTree, loadLevel, planBalance } from "./orbit.ts";
import type { Agent, Task } from "./types.ts";

const agent = (patch: Partial<Agent> = {}): Agent => ({
  id: "pm-skybox",
  name: "Luxskybox PM",
  group: "Brand PM",
  focus: "Awaiting first sync",
  waitingOnFounder: [],
  mode: "active",
  updatedAt: "2026-11-10T04:30:00.000Z",
  order: 1,
  ...patch,
});

const action = (patch: Partial<Action>) => ({ actor: "pm-skybox", kind: "write", status: "proposed", target: "", ...patch }) as Action;
const task = (patch: Partial<Task>) => ({ ownerId: "pm-skybox", status: "open", lane: "todo", ...patch }) as Task;

test("balance gives each task to the lightest person and skips buckets", () => {
  const plan = planBalance(
    [{ id: "a" }, { id: "b" }, { id: "c" }],
    [
      { personId: "shrishti", count: 8 },
      { personId: "megha", count: 0 },
      { personId: "mayank", count: 1 },
      { personId: "unassigned", count: 0 },
      { personId: "everyone", count: 0 },
    ],
  );
  assert.deepEqual(plan, [
    { taskId: "a", personId: "megha" },
    { taskId: "b", personId: "megha" },
    { taskId: "c", personId: "mayank" },
  ]);
});

test("balance with nobody to give work to returns nothing", () => {
  assert.deepEqual(planBalance([{ id: "a" }], [{ personId: "unassigned", count: 0 }]), []);
});

test("load levels", () => {
  assert.equal(loadLevel(0), "room");
  assert.equal(loadLevel(2), "steady");
  assert.equal(loadLevel(4), "busy");
  assert.equal(loadLevel(8), "overloaded");
});

test("agent state comes from stored fields only", () => {
  const state = (patch: Partial<Agent> = {}, actions: Action[] = [], tasks: Task[] = []) => agentState(agent(patch), actions, tasks);
  assert.equal(state(), "sync");
  assert.equal(state({ focus: "Lead follow-ups" }), "idle");
  assert.equal(state({}, [action({ kind: "instruction", actor: "founder", target: "all", status: "approved" })]), "queued");
  assert.equal(state({}, [action({})]), "waiting");
  assert.equal(state({}, [action({ actor: "pm-fh" })]), "sync");
  assert.equal(state({ waitingOnFounder: ["Approve 6 emails"] }), "waiting");
  assert.equal(state({}, [action({ status: "done" })]), "sync");
  assert.equal(state({}, [], [task({})]), "queued");
  assert.equal(state({}, [], [task({}), task({ lane: "doing" })]), "working");
  assert.equal(state({}, [], [task({ status: "done" })]), "sync");
  assert.equal(state({ mode: "parked" }, [action({})], [task({ lane: "doing" })]), "parked");
});

test("the tree is HQ, brand PMs, departments, then day-to-day agents", () => {
  const roster = JSON.parse(readFileSync(new URL("../../seed/seed.json", import.meta.url), "utf8")).agents as Agent[];
  const tree = agentTree(roster);
  const team = (id: string) => [...tree.hq, ...tree.pms, ...tree.departments].find((branch) => branch.head.id === id)?.team.map((item) => item.id);
  assert.deepEqual(tree.hq.map((branch) => branch.head.id), ["hq-main"]);
  assert.deepEqual(tree.pms.map((branch) => branch.head.id), ["pm-skybox", "pm-stays", "pm-fh", "pm-braj"]);
  assert.deepEqual(team("dept-content"), ["dept-copy", "reel-scripts", "reel-prompts", "reel-media", "reel-video", "reel-audio", "reel-editor", "reel-qa"]);
  assert.deepEqual(team("dept-sales-head"), ["dept-inbound", "dept-outbound", "agent-freight"]);
  assert.deepEqual(team("pm-stays"), ["dept-ota"]);
  const shown = [...tree.hq, ...tree.pms, ...tree.departments].flatMap((branch) => [branch.head, ...branch.team]);
  assert.equal(shown.length, roster.length);
  assert.equal(agentTree(roster.filter((item) => item.id !== "dept-content")).departments.filter((branch) => branch.head.id.startsWith("reel-")).length, 7);
});
