import { kolkataDay } from "../../src/lib/dates.ts";
import { personOf } from "../../src/lib/proof.ts";
import type { Task } from "../../src/lib/types.ts";
import { isFree, logFailure, nameOf, sendTask, sentPath, slackIdOf, type Deps } from "./send.ts";
import type { Doc } from "./store.ts";
import { morningList } from "./views.ts";

export const SYNC_CRON = "*/5 * * * *";
/** 9:00 AM in India. Timers use UTC. */
export const MORNING_CRON = "30 3 * * MON-SAT";

const STATE = "slackState/sync";
/** One send makes five calls. With these limits a run makes 45 at most, of the 50 allowed. */
const SEND_LIMIT = 8;
const PAGE = 200;
const OVERLAP_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** `owners` had these tasks before the first run, so they count as told. `from` is where the next run starts reading. */
type State = { start: string; from: string; owners: Record<string, string> };
/** A task whose owner was not told, and its record in `slackTasks`. */
type Waiting = { task: Task; record: Doc | null };

const toTask = ({ id, data }: { id: string; data: any }): Task => ({ ...data, id });
const before = (time: string | Date, ms: number) => new Date(new Date(time).getTime() - ms).toISOString();
const earlier = (a: string, b: string) => (a < b ? a : b);
const later = (a: string, b: string) => (a > b ? a : b);

async function openTasks(deps: Deps): Promise<Task[]> {
  return (await deps.store.query("tasks", [["status", "EQUAL", "open"]])).map(toTask);
}

/* Tasks given in HQ */

async function firstRun(deps: Deps): Promise<void> {
  const start = deps.now().toISOString();
  const owners = Object.fromEntries((await openTasks(deps)).map((task) => [task.id, task.ownerId]));
  const set: State = { start, from: start, owners };
  await deps.store.commit([{ path: STATE, set, mustExist: false }]);
}

function wasTold(task: Task, record: Doc | null, owners: State["owners"]): boolean {
  if (!record) return owners[task.id] === task.ownerId;
  return record.data.ownerId === task.ownerId && Boolean(record.data.ts);
}

async function findWaiting(deps: Deps, tasks: Task[], owners: State["owners"]): Promise<Waiting[]> {
  const open = tasks.filter((task) => task.status === "open" && slackIdOf(deps.config.people, task.ownerId));
  const records = await deps.store.getMany(open.map((task) => sentPath(task.id)));
  return open
    .map((task, index) => ({ task, record: records[index] }))
    .filter(({ task, record }) => !wasTold(task, record, owners));
}

/** True when a message to this owner was started before, but is not known to be sent. */
const wasTried = ({ task, record }: Waiting) => record?.data.ownerId === task.ownerId;

/** The tasks to send in this run. Those that failed before go last, so they cannot hold up a new one. */
function nextToSend(waiting: Waiting[], now: Date): Waiting[] {
  const free = waiting.filter(({ task, record }) => !record || isFree(record.data, task.ownerId, now));
  return [...free.filter((item) => !wasTried(item)), ...free.filter(wasTried)].slice(0, SEND_LIMIT);
}

/** Whoever asked for the task, or else created it. */
async function giverId(deps: Deps, task: Task): Promise<string | undefined> {
  if (task.inboxId) return (await deps.store.get(`inbox/${task.inboxId}`))?.data.raisedBy;
  const [created] = await deps.store.query(`tasks/${task.id}/history`, [["action", "EQUAL", "created"]]);
  return created?.data.personId;
}

async function giverNameOf(deps: Deps, task: Task): Promise<string> {
  const id = await giverId(deps, task).catch((error) => logFailure("task giver", error));
  // HQ signs "admin" when it does not know which admin it was.
  return id && id !== "admin" ? nameOf(deps.config.people, personOf(id)) : "HQ";
}

/** True when the message went out. One failure must not stop the others. */
async function trySend(deps: Deps, { task, record }: Waiting): Promise<boolean> {
  try {
    return await sendTask(deps, task, await giverNameOf(deps, task), record);
  } catch (error) {
    logFailure("send task", error);
    return false;
  }
}

/** `tasks` and `waiting` are ordered by when they last changed. */
function nextFrom({ start, from }: State, tasks: Task[], waiting: Waiting[], now: Date): string {
  const dayAgo = before(now, DAY_MS);
  // A task that keeps failing holds the place for a day. One never tried holds it until it is.
  const held = waiting.find((item) => !wasTried(item) || item.task.updatedAt >= dayAgo);
  const last = tasks.at(-1);
  let next = from;
  if (held) next = held.task.updatedAt;
  else if (last && tasks.length === PAGE) next = last.updatedAt;
  // A time ahead of the clock, or not a time at all, counts as now.
  else if (last) next = before(earlier(last.updatedAt, now.toISOString()), OVERLAP_MS);
  return later(start, earlier(next, before(now, OVERLAP_MS)));
}

/** Messages people about tasks given to them in HQ. Returns how many were sent. */
export async function syncFromHq(deps: Deps): Promise<number> {
  const found = await deps.store.get(STATE);
  if (!found) {
    await firstRun(deps);
    return 0;
  }
  const state: State = found.data;
  const now = deps.now();
  const changed = await deps.store.query("tasks", [["updatedAt", "GREATER_THAN_OR_EQUAL", state.from]], "updatedAt", PAGE);
  const tasks = changed.map(toTask);
  const waiting = await findWaiting(deps, tasks, state.owners);

  const sent = new Set<Waiting>();
  for (const item of nextToSend(waiting, now)) {
    if (await trySend(deps, item)) sent.add(item);
  }

  const left = waiting.filter((item) => !sent.has(item));
  const from = nextFrom(state, tasks, left, now);
  // A conflict means another run saved its place, which is as good.
  if (from !== state.from) await deps.store.commit([{ path: STATE, patch: { from }, version: found.version }]);
  return sent.size;
}

/* The morning list */

async function sendMorningList(deps: Deps, tasks: Task[], personId: string): Promise<boolean> {
  const now = deps.now();
  const today = kolkataDay(now);
  const blocks = morningList(tasks, personId, today);
  if (!blocks) return false;
  const marker = { path: `slackState/morning-${today}-${personId}`, set: { at: now.toISOString() }, mustExist: false };
  if ((await deps.store.commit([marker])) !== "ok") return false;
  const channel = slackIdOf(deps.config.people, personId);
  await deps.slack("chat.postMessage", { channel, text: "Your tasks today", blocks });
  return true;
}

/** Sends each person their list, once a day. Returns how many were sent. */
export async function sendMorningLists(deps: Deps): Promise<number> {
  const tasks = await openTasks(deps);
  let sent = 0;
  for (const personId of new Set(Object.values(deps.config.people).map((person) => person.id))) {
    try {
      if (await sendMorningList(deps, tasks, personId)) sent++;
    } catch (error) {
      logFailure("morning list", error);
    }
  }
  return sent;
}
