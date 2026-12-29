import type { InboxItem, Task } from "../../src/lib/types.ts";
import type { Config } from "./config.ts";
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

/** What `slackTasks` keeps about a task's message. No `ts` means it is not sent yet. */
type Sent = { ownerId: string; giverName: string; claimedAt: string; channel: string | null; ts: string | null };

const STALE_MS = 5 * 60 * 1000;
/** A claim this old can be taken by anyone. */
const RELEASED = new Date(0).toISOString();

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

/** Never logs the message or the input: either can hold private text. */
export function logFailure(label: string, error: unknown): void {
  console.error(`${label}: ${error instanceof Error ? error.constructor.name : "unknown"}`);
}

export const sentPath = (key: string) => `slackTasks/${key}`;

/** Records a task's message as already sent. */
export function sentWrite(taskId: string, ownerId: string, giverName: string, place: Place, now: string): Write {
  const sent: Sent = { ownerId, giverName, claimedAt: now, channel: place.channel, ts: place.ts };
  return { path: sentPath(taskId), set: sent };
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
  const set: Sent = { ownerId, giverName, claimedAt: now.toISOString(), channel: null, ts: null };
  const condition = found ? { version: found.version } : { mustExist: false };
  if ((await deps.store.commit([{ path, set, ...condition }])) === "ok") return set;
  const holder = await deps.store.get(path);
  if (holder && !isFree(holder.data, ownerId, now)) return null;
  // A busy database also answers "conflict", and then nobody is sending it.
  throw new StoreDown("message not claimed");
}

/** Changes this run's claim, unless someone else has taken it since. */
async function updateClaim(deps: Deps, path: string, mine: Sent, patch: Partial<Sent>): Promise<void> {
  const found = await deps.store.get(path);
  if (found?.data.ownerId !== mine.ownerId || found.data.claimedAt !== mine.claimedAt) return;
  await deps.store.commit([{ path, patch, version: found.version }]);
}

type Message = { key: string; ownerId: string; giverName: string; content: object };

/** True when this run sent it. `known` is the message's record, when it was already read. */
async function sendOnce(deps: Deps, message: Message, known?: Doc | null): Promise<boolean> {
  const { key, ownerId, giverName, content } = message;
  const slackId = slackIdOf(deps.config.people, ownerId);
  if (!slackId) return false;
  const path = sentPath(key);
  const found = known === undefined ? await deps.store.get(path) : known;
  const mine = await claim(deps, path, ownerId, giverName, found);
  if (!mine) return false;
  let sent: Place;
  try {
    sent = await deps.slack("chat.postMessage", { channel: slackId, ...content });
  } catch (error) {
    // If this fails too, the claim goes stale and can be taken anyway.
    await updateClaim(deps, path, mine, { claimedAt: RELEASED }).catch(() => {});
    throw error;
  }
  // The message is out, so failing to record it is not a failed send.
  const record = updateClaim(deps, path, mine, { channel: sent.channel, ts: sent.ts });
  await record.catch((error) => logFailure("record message", error));
  return true;
}

/** Messages the owner about a task, once. True when this run sent it. */
export async function sendTask(deps: Deps, task: Task, giverName: string, known?: Doc | null): Promise<boolean> {
  const content = taskMessage(task, giverName, "new");
  return sendOnce(deps, { key: task.id, ownerId: task.ownerId, giverName, content }, known);
}

/** Asks the person to accept a request, once. */
export async function sendRequest(deps: Deps, item: InboxItem, raiserName: string): Promise<void> {
  const content = requestMessage(item.id, item, raiserName, "new");
  await sendOnce(deps, { key: `request-${item.id}`, ownerId: item.assignees[0], giverName: raiserName, content });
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
