import type { InboxItem, Task } from "../../src/lib/types.ts";
import type { Config } from "./config.ts";
import { SlackError } from "./slack.ts";
import { StoreDown, type Doc, type Store, type Write } from "./store.ts";
import type { People } from "./text.ts";
import { escapeText, requestMessage, taskMessage } from "./views.ts";

export type Deps = {
  config: Config;
  store: Pick<Store, "get" | "getMany" | "query" | "commit">;
  slack: (method: string, body: object) => Promise<any>;
  now: () => Date;
  /** Keeps the Worker running for work that goes on after the answer. */
  later: (work: Promise<unknown>) => void;
};

/** One message in Slack. */
export type Place = { channel: string; ts: string };

/** What `slackTasks` keeps about a task's message. No `ts` means it is not sent yet. `tries` counts for this owner only. */
type Sent = { ownerId: string; giverName: string; claimedAt: string; channel: string | null; ts: string | null; tries: number };

const STALE_MS = 5 * 60 * 1000;
/** A claim this old can be taken by anyone. */
const RELEASED = new Date(0).toISOString();
/** The timer stops trying one owner after this many. */
export const MAX_TRIES = 10;
/** Added when a message may have arrived, so it is repeated at most twice. */
const UNCERTAIN_TRIES = 3;

/** Someone linked twice is reached at the first ID. */
export function slackIdOf(people: People, personId: string): string | undefined {
  return Object.keys(people).find((id) => people[id].id === personId);
}

export function nameOf(people: People, personId: string): string {
  return Object.values(people).find((person) => person.id === personId)?.name ?? personId.replaceAll("-", " ");
}

/** Sends one person a line of plain text. */
export async function tell(deps: Deps, slackId: string, text: string): Promise<void> {
  await deps.slack("chat.postMessage", { channel: slackId, text: escapeText(text) });
}

/** Only our own two errors say why. The message of any other can hold private text. */
function describeError(error: unknown): string {
  if (error instanceof SlackError) return `SlackError (${error.message})`;
  if (error instanceof StoreDown) return `StoreDown (${error.message})`;
  return error instanceof Error ? error.constructor.name : "unknown";
}

export function logFailure(label: string, error: unknown): void {
  console.error(`${label}: ${describeError(error)}`);
}

export const sentPath = (key: string) => `slackTasks/${key}`;

/** Records a task's message as already sent. */
export function sentWrite(taskId: string, ownerId: string, giverName: string, place: Place, now: string): Write {
  const sent: Sent = { ownerId, giverName, claimedAt: now, channel: place.channel, ts: place.ts, tries: 1 };
  return { path: sentPath(taskId), set: sent };
}

/** How often a message to this owner was tried. */
export function triesFor(found: Doc | null, ownerId: string): number {
  return found?.data.ownerId === ownerId ? found.data.tries : 0;
}

/** True when a new message to this owner may be sent. */
export function isFree(sent: Sent, ownerId: string, now: Date): boolean {
  const fresh = now.getTime() - Date.parse(sent.claimedAt) <= STALE_MS;
  return sent.ownerId !== ownerId || (!sent.ts && !fresh);
}

/** The claim, for the one run that may send this message. Everyone else gets null. */
async function claim(deps: Deps, path: string, ownerId: string, giverName: string, found: Doc | null): Promise<Sent | null> {
  const now = deps.now();
  if (found && !isFree(found.data, ownerId, now)) return null;
  const tries = triesFor(found, ownerId) + 1;
  const set: Sent = { ownerId, giverName, claimedAt: now.toISOString(), channel: null, ts: null, tries };
  const condition = found ? { version: found.version } : { mustExist: false };
  if ((await deps.store.commit([{ path, set, ...condition }])) === "ok") return set;
  const holder = await deps.store.get(path);
  if (holder && !isFree(holder.data, ownerId, now)) return null;
  // A busy database also answers "conflict", and then nobody is sending it.
  throw new StoreDown("message not claimed");
}

/** Changes a message's record, if there is one and `applies` says so. Tries twice, as HQ can be busy. */
async function updateRecord(deps: Deps, path: string, applies: (sent: Sent) => boolean, change: (sent: Sent) => Partial<Sent>): Promise<void> {
  const attempt = async () => {
    const found = await deps.store.get(path);
    if (!found || !applies(found.data)) return "ok";
    return deps.store.commit([{ path, patch: change(found.data), version: found.version }]);
  };
  try {
    if ((await attempt().catch(() => "conflict")) === "ok") return;
    if ((await attempt()) !== "ok") throw new StoreDown("not recorded");
  } catch (error) {
    // Whether the message went out is already settled, so this changes nothing for the caller.
    logFailure("record message", error);
  }
}

/** Changes this run's claim, unless someone else has taken it since. */
function updateClaim(deps: Deps, path: string, mine: Sent, patch: Partial<Sent>): Promise<void> {
  const isMine = (sent: Sent) => sent.ownerId === mine.ownerId && sent.claimedAt === mine.claimedAt;
  return updateRecord(deps, path, isMine, () => patch);
}

/** Lets a failed message be tried again, and counts one that may have arrived as more tries. */
async function release(deps: Deps, path: string, mine: Sent, error: unknown): Promise<void> {
  const uncertain = error instanceof SlackError && error.message === "unreachable";
  const tries = mine.tries + (uncertain ? UNCERTAIN_TRIES : 0);
  await updateClaim(deps, path, mine, { claimedAt: RELEASED, tries });
  if (tries >= MAX_TRIES) console.error("gave up on a message");
}

type Message = { path: string; ownerId: string; giverName: string; build: () => object };

/** True when this run sent it. `known` is the message's record, when it was already read. */
async function sendOnce(deps: Deps, message: Message, known?: Doc | null): Promise<boolean> {
  const { path, ownerId, giverName, build } = message;
  const slackId = slackIdOf(deps.config.people, ownerId);
  if (!slackId) return false;
  const found = known === undefined ? await deps.store.get(path) : known;
  const mine = await claim(deps, path, ownerId, giverName, found);
  if (!mine) return false;
  let sent: Place;
  try {
    // Built here, so a message that cannot be built counts as a try.
    sent = await deps.slack("chat.postMessage", { channel: slackId, ...build() });
  } catch (error) {
    await release(deps, path, mine, error);
    throw error;
  }
  await updateClaim(deps, path, mine, { channel: sent.channel, ts: sent.ts });
  return true;
}

/** Messages the owner about a task, once. True when this run sent it. */
export async function sendTask(deps: Deps, task: Task, giverName: string, known?: Doc | null): Promise<boolean> {
  // Done releases the record, so a finished task must be stopped here.
  if (task.status === "done") return false;
  const build = () => taskMessage(task, giverName, "new");
  return sendOnce(deps, { path: sentPath(task.id), ownerId: task.ownerId, giverName, build }, known);
}

export const requestPath = (itemId: string, personId: string) => sentPath(`request-${itemId}-${personId}`);

/** Asks one person to accept a request, once. True when this run sent it. */
export async function sendRequest(deps: Deps, item: InboxItem, personId: string, raiserName: string, known?: Doc | null): Promise<boolean> {
  const build = () => requestMessage(item.id, item, raiserName, "new");
  return sendOnce(deps, { path: requestPath(item.id, personId), ownerId: personId, giverName: raiserName, build }, known);
}

/** Tells one person that someone is stuck, once for each form. */
export async function sendStuckNote(deps: Deps, viewId: string, helperId: string, actorName: string, text: string): Promise<void> {
  const build = () => ({ text: escapeText(text) });
  // With the other form records, which are removed when they are old.
  await sendOnce(deps, { path: `slackState/stuck-${viewId}`, ownerId: helperId, giverName: actorName, build });
}

/** Turns an accepted request's message into the task's, for when that did not happen on Accept. */
export async function showAccepted(deps: Deps, task: Task, raiserName: string, place: Place): Promise<void> {
  const sent = await deps.store.get(sentPath(task.id));
  const giverName = sent?.data.giverName ?? raiserName;
  const message = taskMessage(task, giverName, task.lane === "doing" ? "doing" : "accepted");
  await deps.slack("chat.update", { channel: place.channel, ts: place.ts, ...message });
  if (sent) return;
  const record = sentWrite(task.id, task.ownerId, giverName, place, deps.now().toISOString());
  await deps.store.commit([{ ...record, mustExist: false }]);
}

/** Shows a task's new state in its message. */
export async function refreshTask(deps: Deps, task: Task, state: "doing" | "done", place: Place): Promise<void> {
  const sent = await deps.store.get(sentPath(task.id));
  const message = taskMessage(task, sent?.data.giverName ?? "HQ", state);
  await deps.slack("chat.update", { channel: place.channel, ts: place.ts, ...message });
}

/** A record whose message can be sent again. */
const FREE: Partial<Sent> = { claimedAt: RELEASED, channel: null, ts: null, tries: 0 };

/** Slack was busy and changed nothing. After no answer it may have, so that does not count. */
const isPassing = (error: unknown) => error instanceof SlackError && /^(ratelimited|http_429)$/.test(error.message);

/**
 * Shows a task as done, then releases its record, so the timer sends it again if it is reopened.
 * When Slack is only busy the record stays, and the timer tries again, up to MAX_TRIES.
 */
export async function finishMessage(deps: Deps, task: Task, place: Place): Promise<void> {
  // Another owner's message is not this one's to release.
  const isTheirs = (sent: Sent) => sent.ownerId === task.ownerId;
  const path = sentPath(task.id);
  const free = () => updateRecord(deps, path, isTheirs, () => FREE);
  try {
    await refreshTask(deps, task, "done", place);
  } catch (error) {
    if (!isPassing(error)) await free();
    else await updateRecord(deps, path, isTheirs, (sent) => (sent.tries + 1 < MAX_TRIES ? { tries: sent.tries + 1 } : FREE));
    throw error;
  }
  await free();
}
