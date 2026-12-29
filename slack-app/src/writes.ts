import { completionFields, laneFields } from "../../orchestrator/core/proof.ts";
import { cleanUrl, guessName } from "../../src/lib/links.ts";
import { BUCKET_IDS } from "../../src/lib/orbit.ts";
import { checkerFor, personOf } from "../../src/lib/proof.ts";
import type { BrandId, InboxItem, Task, TaskHistory } from "../../src/lib/types.ts";
import type { Write } from "./store.ts";
import { cleanTyped, cutText, cutTitle } from "./text.ts";

export type Form = { title: string; ownerId: string; dueDate: string; brand: BrandId | null; note: string };

const ASSIGNERS = new Set(["abhay", "hari-om", "shrishti"]);
const NAME_LIMIT = 120;
const URL_LIMIT = 800;

/** How HQ signs a person's writes. `personOf` goes back. */
export function actorOf(personId: string): string {
  return personId === "abhay" ? "founder" : personId;
}

export function canAssign(actorId: string, ownerId: string): boolean {
  const person = personOf(actorId);
  return ASSIGNERS.has(person) || person === ownerId;
}

function historyWrite(taskId: string, eventId: string, actorId: string, action: string, summary: string, at: string): Write {
  return { path: `tasks/${taskId}/history/${eventId}`, set: { personId: actorOf(actorId), action, summary, at } };
}

/** An event for a change that can happen more than once. The same moment gives the same ID. */
function laterEvent(taskId: string, actorId: string, action: string, summary: string, now: string): Write {
  return historyWrite(taskId, `${taskId}-${action}-${Date.parse(now)}`, actorId, action, summary, now);
}

type NewTask = Pick<Task, "id" | "title" | "ownerId" | "dueDate" | "note" | "brand" | "inboxId">;

function openTask(fields: NewTask, now: string, today: string): Write {
  const task: Task = {
    ...fields,
    givenDate: today,
    status: "open",
    lane: "todo",
    closedAt: null,
    longTerm: false,
    flagAfterDays: null,
    startedAt: null,
    doneBy: null,
    doneByKind: null,
    proofId: null,
    proofCheck: null,
    checker: null,
    via: "slack",
    dropped: false,
    createdAt: now,
    updatedAt: now,
  };
  return { path: `tasks/${task.id}`, set: task, mustExist: false };
}

export function newTask(id: string, form: Form, actorId: string, now: string, today: string): Write[] {
  const { ownerId, dueDate, brand } = form;
  const title = cutTitle(cleanTyped(form.title));
  const task = { id, title, ownerId, dueDate, brand, note: cleanTyped(form.note), inboxId: null };
  return [
    openTask(task, now, today),
    historyWrite(id, `${id}-created`, actorId, "created", "Gave the task in Slack", now),
  ];
}

export function newRequest(id: string, form: Form, actorId: string, now: string): Write[] {
  const request = {
    title: cutTitle(cleanTyped(form.title)),
    details: cleanTyped(form.note),
    raisedBy: actorOf(actorId),
    assignees: [form.ownerId],
    dueDate: form.dueDate,
    brand: form.brand,
    status: "new",
    response: null,
    note: null,
    taskId: null,
    createdAt: now,
    updatedAt: now,
  };
  return [{ path: `inbox/${id}`, set: request, mustExist: false }];
}

/**
 * The task ID comes from the request, so a request can only become one task.
 * Null when the request has no date, as every task needs one.
 */
export function acceptRequest(item: InboxItem, version: string, personId: string, now: string, today: string): Write[] | null {
  const { dueDate, brand } = item;
  if (!dueDate) return null;
  const id = `slack-accept-${item.id}`;
  const title = cutTitle(cleanTyped(item.title));
  // The details can hold the link back to the Slack message.
  const task = { id, title, ownerId: personId, dueDate, brand, note: cleanTyped(item.details), inboxId: item.id };
  return [
    openTask(task, now, today),
    { path: `inbox/${item.id}`, patch: { status: "picked_up", taskId: id, updatedAt: now }, version },
    historyWrite(id, `${id}-accepted`, personId, "accepted", "Accepted from the main bucket", now),
  ];
}

function undrop(task: Task): { dropped?: false } {
  return task.dropped ? { dropped: false } : {};
}

function taskPatch(task: Task, version: string, fields: object): Write {
  return { path: `tasks/${task.id}`, patch: { ...fields, ...undrop(task) }, version };
}

export function startTask(task: Task, version: string, actorId: string, now: string): Write[] {
  return [
    taskPatch(task, version, laneFields(task, "doing", now)),
    laterEvent(task.id, actorId, "status", "Moved to Doing", now),
  ];
}

/** Null when the link is not a good https link. */
export function finishTask(
  task: Task,
  version: string,
  actorId: string,
  url: string,
  proofId: string,
  history: Pick<TaskHistory, "action" | "personId">[],
  now: string,
): Write[] | null {
  const link = cleanUrl(url);
  if (!link || link.length > URL_LIMIT) return null;
  const done = completionFields({
    task,
    actorId: personOf(actorId),
    agentIds: [],
    noOwnerIds: [...BUCKET_IDS],
    proofId,
    checker: "",
    now,
  });
  const proof = {
    id: proofId,
    parentType: "task",
    parentId: task.id,
    name: cutText(`Proof: ${guessName(link).replaceAll("@", "") || "Link"}`, NAME_LIMIT),
    url: link,
    addedBy: actorOf(actorId),
    addedAt: now,
  };
  return [
    { path: `attachments/${proofId}`, set: proof, mustExist: false },
    taskPatch(task, version, { ...done, checker: checkerFor(done.doneBy, history) }),
    laterEvent(task.id, actorId, "status", "Marked done with proof", now),
  ];
}

/** Being stuck changes nothing on the task. It is only logged, once for each form. */
export function stuckNote(task: Task, actorId: string, line: string, viewId: string, now: string): Write {
  const event = historyWrite(task.id, `${task.id}-stuck-${viewId}`, actorId, "stuck", `Stuck: ${cleanTyped(line)}`, now);
  return { ...event, mustExist: false };
}
