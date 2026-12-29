import { kolkataDay } from "../../src/lib/dates.ts";
import { personOf } from "../../src/lib/proof.ts";
import type { Task } from "../../src/lib/types.ts";
import { isFree, logFailure, MAX_TRIES, nameOf, sendTask, sentPath, slackIdOf, triesFor, type Deps } from "./send.ts";
import type { Doc } from "./store.ts";
import { morningList } from "./views.ts";

export const SYNC_CRON = "*/5 * * * *";
/** 9:00 AM in India. Timers use UTC. */
export const MORNING_CRON = "30 3 * * MON-SAT";

const STATE = "slackState/sync";
/** One send makes five calls. With these limits a run makes 45 at most, of the 50 allowed. */
const SEND_LIMIT = 8;
const PAGE = 200;
/** After this many tries a task waits for the hourly check, and no longer holds the place. */
const QUICK_TRIES = 3;
/** The run that starts in these first minutes of an hour is the hourly check. */
const HOURLY_MINUTES = 5;
const OVERLAP_MS = 10 * 60 * 1000;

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

/** The tasks still to send, without those already tried `maxTries` times. */
async function findWaiting(deps: Deps, tasks: Task[], owners: State["owners"], maxTries: number): Promise<Waiting[]> {
  const open = tasks.filter((task) => task.status === "open" && slackIdOf(deps.config.people, task.ownerId));
  const records = await deps.store.getMany(open.map((task) => sentPath(task.id)));
  return open
    .map((task, index) => ({ task, record: records[index] }))
    .filter(({ task, record }) => !wasTold(task, record, owners) && triesFor(record, task.ownerId) < maxTries);
}

/** The tasks to send in this run. Those that failed before go last, so they cannot hold up a new one. */
function nextToSend(waiting: Waiting[], now: Date): Waiting[] {
  const free = waiting.filter(({ task, record }) => !record || isFree(record.data, task.ownerId, now));
  const wasTried = ({ task, record }: Waiting) => triesFor(record, task.ownerId) > 0;
  return [...free.filter((item) => !wasTried(item)), ...free.filter(wasTried)].slice(0, SEND_LIMIT);
}

/** Whoever asked for the task, or else created it. */
async function giverId(deps: Deps, task: Task): Promise<string | undefined> {
  if (task.inboxId) return (await deps.store.get(`inbox/${task.inboxId}`))?.data.raisedBy;
  const [created] = await deps.store.query(`tasks/${task.id}/history`, [["action", "EQUAL", "created"]]);
  return created?.data.personId;
}

async function giverNameOf(deps: Deps, task: Task): Promise<string> {
  try {
    const id = await giverId(deps, task);
    // HQ signs "admin" when it does not know which admin it was.
    return id && id !== "admin" ? nameOf(deps.config.people, personOf(id)) : "HQ";
  } catch (error) {
    logFailure("task giver", error);
    return "HQ";
  }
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

/** Where the next run starts reading. `tasks` are ordered by when they last changed, and `held` is the oldest still waiting. */
function nextFrom({ start, from }: State, tasks: Task[], held: Task | undefined, now: Date): string {
  const last = tasks.at(-1);
  let next = from;
  if (held) next = held.updatedAt;
  else if (last && tasks.length === PAGE) next = last.updatedAt;
  // A time ahead of the clock, or not a time at all, counts as now.
  else if (last) next = before(earlier(last.updatedAt, now.toISOString()), OVERLAP_MS);
  return later(start, earlier(next, before(now, OVERLAP_MS)));
}

async function changedTasks(deps: Deps, from: string): Promise<Task[]> {
  return (await deps.store.query("tasks", [["updatedAt", "GREATER_THAN_OR_EQUAL", from]], "updatedAt", PAGE)).map(toTask);
}

/**
 * Messages people about tasks given to them in HQ. Returns how many were sent.
 * Once an hour it reads every open task, to find any that were saved with an older time or failed before.
 */
export async function syncFromHq(deps: Deps): Promise<number> {
  const found = await deps.store.get(STATE);
  if (!found) {
    await firstRun(deps);
    return 0;
  }
  const state: State = found.data;
  const now = deps.now();
  const hourly = now.getUTCMinutes() < HOURLY_MINUTES;
  const tasks = hourly ? await openTasks(deps) : await changedTasks(deps, state.from);
  const waiting = await findWaiting(deps, tasks, state.owners, hourly ? MAX_TRIES : QUICK_TRIES);

  const sent = new Set<Waiting>();
  for (const item of nextToSend(waiting, now)) {
    if (await trySend(deps, item)) sent.add(item);
  }

  if (hourly) return sent.size;

  const held = waiting.find((item) => !sent.has(item))?.task;
  const from = nextFrom(state, tasks, held, now);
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
