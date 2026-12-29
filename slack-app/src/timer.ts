import { kolkataDay } from "../../src/lib/dates.ts";
import { personOf } from "../../src/lib/proof.ts";
import type { InboxItem, Task } from "../../src/lib/types.ts";
import { finishMessage, isFree, logFailure, MAX_TRIES, nameOf, requestPath, sendRequest, sendTask, sentPath, slackIdOf, triesFor, type Deps } from "./send.ts";
import type { Doc, Where } from "./store.ts";
import { morningList } from "./views.ts";

export const SYNC_CRON = "*/5 * * * *";
/** 9:00 AM in India. Timers use UTC. */
export const MORNING_CRON = "30 3 * * MON-SAT";

const STATE = "slackState/sync";
/** One send makes six calls, or eight when its record must be written twice. A run then makes 47 at most, of the 50 allowed. */
const SEND_LIMIT = 5;
const PAGE = 200;
/** After this many tries a task waits for the hourly check, and no longer holds the place. */
const QUICK_TRIES = 3;
/** The run that starts in these first minutes of an hour is the hourly check. */
const HOURLY_MINUTES = 5;
const OVERLAP_MS = 10 * 60 * 1000;
/** The furthest back a run reads when nothing is waiting, so a big change is not read all day. */
const LOOK_BACK_MS = 60 * 60 * 1000;
/** Slack refuses a form long before this, so its record is no longer needed. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const REMOVE_LIMIT = 200;

/** `owners` had these tasks before the first run, so they count as told. `from` is where the next run starts reading. */
type State = { start: string; from: string; owners: Record<string, string> };
/** One message to send or change. `personId` gets it, and `record` is what is kept about it. */
type Job = { label: string; personId: string; record: Doc | null; task?: Task; run: () => Promise<boolean> };

const toTask = ({ id, data }: { id: string; data: any }): Task => ({ ...data, id });
const toItem = ({ id, data }: { id: string; data: any }): InboxItem => ({ ...data, id });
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

/** Tries that failed count against a job. After `maxTries` it is left alone. */
const canTry = (record: Doc | null, personId: string, maxTries: number) => triesFor(record, personId) < maxTries;

function taskJobs(deps: Deps, tasks: Task[], records: (Doc | null)[], owners: State["owners"], maxTries: number): Job[] {
  return tasks.flatMap((task, index): Job[] => {
    const record = records[index];
    const job = { personId: task.ownerId, record, task };
    if (task.status === "open") {
      if (wasTold(task, record, owners) || !canTry(record, task.ownerId, maxTries)) return [];
      return [{ ...job, label: "send task", run: () => sendFresh(deps, task.id, task.ownerId, record) }];
    }
    // Finished in HQ, so its message still has buttons.
    if (!record?.data.ts || record.data.ownerId !== task.ownerId) return [];
    return [{ ...job, label: "finish task", run: () => finish(deps, task, record) }];
  });
}

type Asked = { item: InboxItem; personId: string };

/** Everyone in Slack who can accept a request, one by one. Those from before the first run count as told. */
function askedPeople(deps: Deps, items: InboxItem[], start: string): Asked[] {
  return items
    .filter((item) => item.status === "new" && !item.taskId && item.createdAt >= start)
    .flatMap((item) => [...new Set(item.assignees ?? [])].map((personId) => ({ item, personId })))
    .filter(({ item, personId }) => slackIdOf(deps.config.people, personId) && personId !== personOf(item.raisedBy));
}

function requestJobs(deps: Deps, asked: Asked[], records: (Doc | null)[], maxTries: number): Job[] {
  return asked.flatMap(({ item, personId }, index): Job[] => {
    const record = records[index];
    if (record?.data.ts || !canTry(record, personId, maxTries)) return [];
    return [{ label: "send request", personId, record, run: () => askFresh(deps, item.id, personId, record) }];
  });
}

/** The jobs for this run. Those that failed before go last, so they cannot hold up a new one. */
function nextJobs(jobs: Job[], now: Date): Job[] {
  const isFinish = ({ record }: Job) => Boolean(record?.data.ts);
  const free = jobs.filter((job) => !job.record || isFinish(job) || isFree(job.record.data, job.personId, now));
  const wasTried = (job: Job) => !isFinish(job) && triesFor(job.record, job.personId) > 0;
  return [...free.filter((job) => !wasTried(job)), ...free.filter(wasTried)].slice(0, SEND_LIMIT);
}

/** Reads the task again, as it can be finished or passed on while this run works. */
async function sendFresh(deps: Deps, id: string, ownerId: string, record: Doc | null): Promise<boolean> {
  const found = await deps.store.get(`tasks/${id}`);
  if (found?.data.ownerId !== ownerId || found.data.status !== "open") return false;
  const task = toTask({ id, data: found.data });
  return sendTask(deps, task, await giverNameOf(deps, task), record);
}

async function askFresh(deps: Deps, id: string, personId: string, record: Doc | null): Promise<boolean> {
  const found = await deps.store.get(`inbox/${id}`);
  if (found?.data.status !== "new" || found.data.taskId || !found.data.assignees?.includes(personId)) return false;
  const raiser = personOf(found.data.raisedBy);
  const raiserName = raiser === "admin" ? "HQ" : nameOf(deps.config.people, raiser);
  return sendRequest(deps, toItem({ id, data: found.data }), personId, raiserName, record);
}

async function finish(deps: Deps, task: Task, record: Doc): Promise<boolean> {
  await finishMessage(deps, task, { channel: record.data.channel, ts: record.data.ts });
  return true;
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

/** True when the job is done. One failure must not stop the others. */
async function tryJob({ label, run }: Job): Promise<boolean> {
  try {
    return await run();
  } catch (error) {
    logFailure(label, error);
    return false;
  }
}

/** Where the next run starts reading. `tasks` are ordered by when they last changed, and `held` is the oldest still waiting. */
function nextFrom({ from }: State, tasks: Task[], held: Task | undefined, now: Date): string {
  const last = tasks.at(-1);
  let next = from;
  // The space sorts just after this time, so the next run goes past it. Finished tasks behind the page are not looked for.
  const past = last && isJammed(tasks) ? `${last.updatedAt} ` : null;
  if (held) next = past ? earlier(held.updatedAt, past) : held.updatedAt;
  else if (past) next = past;
  else if (last && tasks.length === PAGE) next = last.updatedAt;
  // A time ahead of the clock, or not a time at all, counts as now.
  else if (last) next = later(before(earlier(last.updatedAt, now.toISOString()), OVERLAP_MS), before(now, LOOK_BACK_MS));
  // Going back would read a jammed page for ever.
  return later(from, earlier(next, before(now, OVERLAP_MS)));
}

/** True when a full page has one single time, as after a large import. There can be more tasks behind it. */
function isJammed(tasks: Task[]): boolean {
  return tasks.length === PAGE && tasks[0].updatedAt === tasks[PAGE - 1].updatedAt;
}

async function changedTasks(deps: Deps, from: string): Promise<Task[]> {
  return (await deps.store.query("tasks", [["updatedAt", "GREATER_THAN_OR_EQUAL", from]], "updatedAt", PAGE)).map(toTask);
}

/** Requests still to accept. A quick run reads only the latest ones. */
async function newRequests(deps: Deps, hourly: boolean, now: Date): Promise<InboxItem[]> {
  const where: Where = hourly ? ["status", "EQUAL", "new"] : ["updatedAt", "GREATER_THAN_OR_EQUAL", before(now, OVERLAP_MS)];
  return (await deps.store.query("inbox", [where])).map(toItem);
}

/** Every message these tasks and requests still need. */
async function findJobs(deps: Deps, tasks: Task[], items: InboxItem[], state: State, maxTries: number): Promise<Job[]> {
  const linked = tasks.filter((task) => slackIdOf(deps.config.people, task.ownerId));
  const asked = askedPeople(deps, items, state.start);
  const paths = [...linked.map((task) => sentPath(task.id)), ...asked.map(({ item, personId }) => requestPath(item.id, personId))];
  const records = await deps.store.getMany(paths);
  return [
    ...taskJobs(deps, linked, records.slice(0, linked.length), state.owners, maxTries),
    ...requestJobs(deps, asked, records.slice(linked.length), maxTries),
  ];
}

/**
 * Messages people about tasks and requests given to them in HQ, and closes the messages of tasks finished there.
 * Returns how many messages were sent or closed.
 * Once an hour it reads every open task and request, to find any that were saved with an older time or failed before.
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
  const behind = !hourly && isJammed(tasks) ? await openTasks(deps) : [];
  const seen = [...new Map([...behind, ...tasks].map((task) => [task.id, task])).values()];
  const jobs = await findJobs(deps, seen, await newRequests(deps, hourly, now), state, hourly ? MAX_TRIES : QUICK_TRIES);

  const done = new Set<Job>();
  for (const job of nextJobs(jobs, now)) {
    if (await tryJob(job)) done.add(job);
  }

  if (hourly) return done.size;

  const left = jobs.flatMap((job) => (job.task && !done.has(job) ? [job.task] : []));
  const held = left.sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : 1))[0];
  const from = nextFrom(state, tasks, held, now);
  // A conflict means another run saved its place, which is as good.
  if (from !== state.from) await deps.store.commit([{ path: STATE, patch: { from }, version: found.version }]);
  return done.size;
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
  await removeOld(deps).catch((error) => logFailure("remove old records", error));
  return sent;
}

/** Removes this app's own records of old forms and morning lists. Where the timer last read has neither field, so it stays. */
async function removeOld(deps: Deps): Promise<void> {
  const limit = before(deps.now(), KEEP_MS);
  for (const field of ["at", "claimedAt"]) {
    const old = await deps.store.query("slackState", [[field, "LESS_THAN", limit]], field, REMOVE_LIMIT);
    if (old.length) await deps.store.commit(old.map(({ id }) => ({ path: `slackState/${id}`, remove: true })));
  }
}
