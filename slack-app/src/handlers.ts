import { cleanFolderMap, folderFor } from "../../orchestrator/core/proof.ts";
import { kolkataDay } from "../../src/lib/dates.ts";
import { personOf } from "../../src/lib/proof.ts";
import type { InboxItem, Task } from "../../src/lib/types.ts";
import { finishMessage, logFailure, nameOf, refreshTask, sendRequest, sendStuckNote, sendTask, sentWrite, showAccepted, slackIdOf, tell, type Deps, type Place } from "./send.ts";
import { SlackError, verifySlack } from "./slack.ts";
import { StoreDown, type Write } from "./store.ts";
import { cleanText, cleanTyped, cutText, draftFrom } from "./text.ts";
import { doneForm, formErrors, NOTE_LIMIT, noticeView, readForm, stuckForm, taskForm, taskMessage } from "./views.ts";
import { acceptRequest, canAssign, finishTask, newRequest, newTask, startTask, stuckNote } from "./writes.ts";

/** Slack waits 3 seconds for a form's answer. */
const FORM_BUDGET_MS = 2500;

const NOT_LINKED = "Ask Hari Om to add you to HQ in Slack.";
const CLOSED = "This task is already closed.";
const CHANGED = "This task changed in HQ. Try again.";
const ACCEPTED = "This request was already accepted.";
const REQUEST_CLOSED = "This request is closed.";
const NO_DATE = "This request has no due date. Add one in HQ first.";
const HQ_DOWN = "HQ did not answer. Try again in a minute.";
const FIRST_SAVED = "The first version was already saved. Close this form and change it in HQ.";
const NOBODY_TOLD = "Saved in HQ, but nobody was told. Tell someone yourself.";
const notSent = (name: string) => `Saved in HQ, but the message to ${name} was not sent. Tell them yourself.`;
const NOTE_SAVED = "Your first note was already saved. To add more, close this form and press I'm stuck again.";
const NOT_OPENED = "The form did not open. Try again.";
const MAYBE_OPENED = "Slack was slow. If the form did not open, try again.";
const NO_TASK = "Close this form and press the button again.";
const notSaved = (next: string) => `HQ did not answer, so this may not be saved. ${next}`;

type Actor = { slackId: string; id: string; name: string };
/** The task or request a button belongs to, and the message it was on. */
type Press = Place & { id: string };
type Found = { task: Task; version: string };
/** `after` runs once the form is answered. */
type FormResult = { errors: Record<string, string>; after?: () => Promise<void> } | { after: () => Promise<void> };

const json = (body: object) => Response.json(body);
const empty = () => new Response(null, { status: 200 });
const onlyYou = (text: string) => json({ response_type: "ephemeral", text });

function background(deps: Deps, label: string, work: Promise<unknown>): void {
  deps.later(work.catch((error) => logFailure(label, error)));
}

function parseJson(text: unknown): any {
  try {
    return JSON.parse(String(text));
  } catch {
    return null;
  }
}

/** A command in the shape of an interaction, or null when it is not one. */
function readCommand(fields: URLSearchParams): any {
  const [team, user] = [fields.get("team_id"), fields.get("user_id")];
  if (!team || !user) return null;
  return { type: "command", team: { id: team }, user: { id: user }, trigger_id: fields.get("trigger_id"), text: fields.get("text") ?? "" };
}

function readInteraction(fields: URLSearchParams): any {
  const payload = parseJson(fields.get("payload"));
  return payload?.type && payload.user?.id ? payload : null;
}

/** Answers one signed request from Slack. */
export async function handleSlack(request: Request, deps: Deps): Promise<Response> {
  const { signingSecret, team, people } = deps.config;
  const body = await request.text();
  const signed = await verifySlack({
    body,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
    secret: signingSecret,
    nowSeconds: Math.floor(deps.now().getTime() / 1000),
  });
  if (!signed) return new Response("Bad signature", { status: 401 });

  const read = new URL(request.url).pathname === "/slack/command" ? readCommand : readInteraction;
  const payload = read(new URLSearchParams(body));
  if (!payload) return new Response("Unreadable request", { status: 400 });
  if (payload.team?.id !== team) return onlyYou(NOT_LINKED);

  const slackId: string = payload.user.id;
  const person = people[slackId];
  if (!person && payload.type === "command") return onlyYou(NOT_LINKED);
  if (!person) {
    background(deps, "not linked", tell(deps, slackId, NOT_LINKED));
    return empty();
  }
  return route(deps, { slackId, ...person }, payload);
}

async function route(deps: Deps, actor: Actor, payload: any): Promise<Response> {
  if (payload.type === "command") return openFromCommand(deps, payload);
  if (payload.type === "view_submission") return submitForm(deps, actor, payload.view);
  if (payload.type === "message_action" && payload.callback_id === "make_task") {
    background(deps, "make_task", openFromMessage(deps, actor, payload));
  }
  if (payload.type === "block_actions") pressButton(deps, actor, payload);
  return empty();
}

/* Opening the task form */

async function openFromCommand(deps: Deps, payload: any): Promise<Response> {
  const { people } = deps.config;
  const today = kolkataDay(deps.now());
  const { title, brand, ownerId, dueDate } = draftFrom(payload.text, today, people);
  const draft = { title, brand, ownerId: ownerId ?? undefined, dueDate: dueDate ?? undefined };
  try {
    await deps.slack("views.open", { trigger_id: payload.trigger_id, view: taskForm(draft, people, today) });
  } catch (error) {
    logFailure("open form", error);
    return onlyYou(NOT_OPENED);
  }
  return empty();
}

/** Opens a form and returns its ID. When it does not open the person is told, and gets null. */
async function openForm(deps: Deps, actor: Actor, payload: any, view: object): Promise<string | null> {
  try {
    return (await deps.slack("views.open", { trigger_id: payload.trigger_id, view })).view.id;
  } catch (error) {
    logFailure("open form", error);
    const unsure = error instanceof SlackError && error.message === "unreachable";
    await tell(deps, actor.slackId, unsure ? MAYBE_OPENED : NOT_OPENED);
    return null;
  }
}

/** The message's address, or null when any part of it looks wrong. */
function messageLink(payload: any): string | null {
  const domain = String(payload.team.domain ?? "");
  const channel = String(payload.channel?.id ?? "");
  const ts = String(payload.message?.ts ?? "");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(domain)) return null;
  if (!/^[A-Z0-9]{1,30}$/.test(channel) || !/^\d{1,12}\.\d{1,8}$/.test(ts)) return null;
  return `https://${domain}.slack.com/archives/${channel}/p${ts.replace(".", "")}`;
}

function noteWithLink(text: string, link: string | null): string {
  if (!link) return cutText(text, NOTE_LIMIT);
  return `${cutText(text, NOTE_LIMIT - link.length - 2)}\n\n${link}`.trim();
}

async function openFromMessage(deps: Deps, actor: Actor, payload: any): Promise<void> {
  const { people } = deps.config;
  const text = cleanText(payload.message?.text ?? "", people);
  // The text is trimmed, so its first line is not empty.
  const draft = { title: text.split("\n")[0], note: noteWithLink(text, messageLink(payload)) };
  await openForm(deps, actor, payload, taskForm(draft, people, kolkataDay(deps.now())));
}

/* Buttons */

/** Checks what comes back from Slack before it is used as a path. */
function readPress(value: any): Press | null {
  const { id, channel, ts } = value ?? {};
  const good = [id, channel, ts].every((item) => typeof item === "string" && /^\w[\w.-]*$/.test(item));
  return good ? { id, channel, ts } : null;
}

function pressButton(deps: Deps, actor: Actor, payload: any): void {
  const { action_id, value } = payload.actions?.[0] ?? {};
  const press = readPress({ id: value, channel: payload.channel?.id, ts: payload.message?.ts });
  if (!press) return;
  const actions: Record<string, () => Promise<void>> = {
    task_start: () => start(deps, actor, press),
    task_done: () => openDone(deps, actor, press, payload),
    task_stuck: () => openStuck(deps, actor, press, payload),
    request_accept: () => accept(deps, actor, press),
  };
  if (!Object.hasOwn(actions, action_id)) return;
  const work = actions[action_id]().catch((error) => {
    if (!(error instanceof StoreDown)) throw error;
    logFailure(action_id, error);
    return tell(deps, actor.slackId, HQ_DOWN);
  });
  background(deps, action_id, work);
}

async function readTask(deps: Deps, id: string): Promise<Found | null> {
  const found = await deps.store.get(`tasks/${id}`);
  return found && { task: { ...found.data, id }, version: found.version };
}

const nowWith = (deps: Deps, personId: string) => `This task is now with ${nameOf(deps.config.people, personId)}.`;

/** The task when it is this person's own, else why they cannot act on it. A missing task counts as closed. */
function check(deps: Deps, actor: Actor, found: Found | null): Found | { refused: string } {
  if (!found || found.task.status === "done") return { refused: CLOSED };
  const { ownerId } = found.task;
  return ownerId === actor.id ? found : { refused: nowWith(deps, ownerId) };
}

/** Tries again once when someone else changed the document first. */
async function tryTwice(deps: Deps, actor: Actor, attempt: () => Promise<"conflict" | void>): Promise<void> {
  if ((await attempt()) !== "conflict") return;
  if ((await attempt()) === "conflict") await tell(deps, actor.slackId, CHANGED);
}

function start(deps: Deps, actor: Actor, press: Press): Promise<void> {
  return tryTwice(deps, actor, async () => {
    const checked = check(deps, actor, await readTask(deps, press.id));
    if ("refused" in checked) return tell(deps, actor.slackId, checked.refused);
    const { task, version } = checked;
    if (task.lane !== "doing") {
      const writes = startTask(task, version, actor.id, deps.now().toISOString());
      if ((await deps.store.commit(writes)) === "conflict") return "conflict";
    }
    await refreshTask(deps, task, "doing", press);
  });
}

/** The tasks made from a request. HQ saves the task first, and does not always name it on the request. */
async function tasksFrom(deps: Deps, item: InboxItem): Promise<Task[]> {
  if (item.taskId) {
    const found = await readTask(deps, item.taskId);
    return found ? [found.task] : [];
  }
  const found = await deps.store.query("tasks", [["inboxId", "EQUAL", item.id]]);
  return found.map(({ id, data }) => ({ ...data, id }));
}

/** Someone who already accepted gets their task's buttons back. Anyone else is told why there is nothing to accept. */
async function acceptedBefore(deps: Deps, actor: Actor, press: Press, item: InboxItem, tasks: Task[]): Promise<void> {
  if (tasks.length === 0) return tell(deps, actor.slackId, REQUEST_CLOSED);
  const own = tasks.find((task) => task.status === "open" && task.ownerId === actor.id);
  if (!own) return tell(deps, actor.slackId, ACCEPTED);
  await showAccepted(deps, own, nameOf(deps.config.people, personOf(item.raisedBy)), press);
}

function accept(deps: Deps, actor: Actor, press: Press): Promise<void> {
  return tryTwice(deps, actor, async () => {
    const found = await deps.store.get(`inbox/${press.id}`);
    if (!found) return tell(deps, actor.slackId, REQUEST_CLOSED);
    const item: InboxItem = { ...found.data, id: press.id };
    const tasks = await tasksFrom(deps, item);
    if (item.status !== "new" || item.taskId || tasks.length) return acceptedBefore(deps, actor, press, item, tasks);
    const assignees = item.assignees ?? [];
    if (!assignees.includes(actor.id)) return tell(deps, actor.slackId, nowWith(deps, assignees[0] ?? "someone-else"));

    const now = deps.now();
    const at = now.toISOString();
    const writes = acceptRequest(item, found.version, actor.id, at, kolkataDay(now));
    if (!writes) return tell(deps, actor.slackId, NO_DATE);
    const task: Task = savedBy(writes[0]);
    const giverName = nameOf(deps.config.people, personOf(item.raisedBy));
    // Saved together, so the timer never sees a task without its message.
    const sent = sentWrite(task.id, actor.id, giverName, press, at);
    if ((await deps.store.commit([...writes, sent])) === "conflict") return "conflict";
    const { channel, ts } = press;
    await deps.slack("chat.update", { channel, ts, ...taskMessage(task, giverName, "accepted") });
  });
}

/** The task's name, read from its message so the form can open before HQ answers. */
function titleIn(payload: any): string {
  const text = cleanText(payload.message?.text ?? "", {});
  return /: (.+)$/s.exec(text)?.[1] ?? "Your task";
}

/** Reads the task behind a form that is already open. A task that cannot be changed turns the form into a notice. */
async function checkOpened(deps: Deps, actor: Actor, press: Press, viewId: string): Promise<Task | null> {
  const checked = check(deps, actor, await readTask(deps, press.id));
  if (!("refused" in checked)) return checked.task;
  await deps.slack("views.update", { view_id: viewId, view: noticeView(checked.refused) });
  return null;
}

async function openDone(deps: Deps, actor: Actor, press: Press, payload: any): Promise<void> {
  const meta = JSON.stringify(press);
  const viewId = await openForm(deps, actor, payload, doneForm(meta, titleIn(payload), null));
  if (!viewId) return;
  const task = await checkOpened(deps, actor, press, viewId);
  const folder = task && (await folderOf(deps, task));
  if (folder) await deps.slack("views.update", { view_id: viewId, view: doneForm(meta, task.title, folder) });
}

async function openStuck(deps: Deps, actor: Actor, press: Press, payload: any): Promise<void> {
  const viewId = await openForm(deps, actor, payload, stuckForm(JSON.stringify(press), titleIn(payload)));
  if (viewId) await checkOpened(deps, actor, press, viewId);
}

/** The Drive folder is only a help, so a failed read is the same as having none. */
async function folderOf(deps: Deps, task: Task): Promise<string | null> {
  try {
    const found = await deps.store.get("config/proofFolders");
    return folderFor(cleanFolderMap(found?.data.folders), task.brand, task.ownerId);
  } catch (error) {
    logFailure("proof folder", error);
    return null;
  }
}

/* Submitted forms */

function submitForm(deps: Deps, actor: Actor, view: any): Promise<Response> | Response {
  const callback = view?.callback_id;
  if (callback === "task_create") {
    return answerForm(deps, callback, saveNew(deps, actor, view), { title: notSaved("Press Create again. It will not make two.") });
  }
  if (callback === "task_done") {
    return answerForm(deps, callback, saveDone(deps, actor, view), { link: notSaved("Press Mark done again.") });
  }
  if (callback === "task_stuck") {
    return answerForm(deps, callback, saveStuck(deps, actor, view), { line: notSaved("Press Send again. It will not send two.") });
  }
  return empty();
}

/** The work's result, or "late" when it takes too long. */
async function withinBudget<T>(work: Promise<T>): Promise<T | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), FORM_BUDGET_MS);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Closes the form once the work is saved, or shows what is wrong.
 * Work that is late goes on, and its messages are sent if it was saved after all. Each has a claim, which stops a second
 * message when the form is sent again.
 */
async function answerForm(deps: Deps, label: string, work: Promise<FormResult>, whenDown: Record<string, string>): Promise<Response> {
  const result = await withinBudget(work).catch((error): FormResult => {
    if (!(error instanceof StoreDown)) throw error;
    logFailure(label, error);
    return { errors: whenDown };
  });
  if (result === "late") {
    logFailure(label, new StoreDown("out of time"));
    background(deps, label, work.then((saved) => saved.after?.()));
    return json({ response_action: "errors", errors: whenDown });
  }
  if (result.after) background(deps, label, result.after());
  if ("errors" in result) return json({ response_action: "errors", errors: result.errors });
  return json({ response_action: "clear" });
}

const savedBy = (write: Write): any => ("set" in write ? write.set : null);

/** What a person fills in, as a task and as a request keep it. */
const TASK_FIELDS = ["title", "ownerId", "dueDate", "brand", "note"];
const REQUEST_FIELDS = ["title", "assignees", "dueDate", "brand", "details"];

const isTask = (path: string) => path.startsWith("tasks/");

function sameFields(path: string, saved: any, sent: any): boolean {
  const fields = isTask(path) ? TASK_FIELDS : REQUEST_FIELDS;
  return fields.every((field) => JSON.stringify(saved[field]) === JSON.stringify(sent[field]));
}

/**
 * Saves a form's task or request once. A form sent again gets what it saved the first time, and whether that is the same.
 * The marker is shared by both kinds, so changing the person cannot save one of each.
 */
async function createOnce(deps: Deps, viewId: string, writes: Write[], at: string) {
  const { path } = writes[0];
  const sent = savedBy(writes[0]);
  const marker = { path: `slackState/form-${viewId}`, set: { path, at }, mustExist: false };
  if ((await deps.store.commit([...writes, marker])) === "ok") return { path, data: sent, same: true };
  const savedPath: string = (await deps.store.get(marker.path))?.data.path ?? path;
  const found = await deps.store.get(savedPath);
  // A busy database also answers "conflict", and then nothing is saved.
  if (!found) throw new StoreDown("nothing saved");
  return { path: savedPath, data: found.data, same: savedPath === path && sameFields(path, found.data, sent) };
}

/** The sender waits for an answer to these, so they are told at once when sending fails. */
async function sendOrAdmit(deps: Deps, actor: Actor, name: string, sending: Promise<unknown>): Promise<void> {
  try {
    await sending;
  } catch (error) {
    await tell(deps, actor.slackId, notSent(name));
    throw error;
  }
}

async function sendNew(deps: Deps, actor: Actor, path: string, data: any): Promise<void> {
  if (isTask(path)) return void (await sendTask(deps, data, actor.name));
  // HQ may have changed the request since it was saved.
  if (!data.assignees?.length) return tell(deps, actor.slackId, NOBODY_TOLD);
  const name = nameOf(deps.config.people, data.assignees[0]);
  await sendOrAdmit(deps, actor, name, sendRequest(deps, data, data.assignees[0], actor.name));
}

async function saveNew(deps: Deps, actor: Actor, view: any): Promise<FormResult> {
  const now = deps.now();
  const at = now.toISOString();
  const today = kolkataDay(now);
  const form = readForm(view.state?.values ?? {});
  const errors = formErrors(form, today);
  if (!errors.owner && !slackIdOf(deps.config.people, form.ownerId)) errors.owner = "Pick someone from the list.";
  if (Object.keys(errors).length) return { errors };

  const id = `slack-${view.id}`;
  const assigns = canAssign(actor.id, form.ownerId);
  const writes = assigns ? newTask(id, form, actor.id, at, today) : newRequest(id, form, actor.id, at);
  const { path, data, same } = await createOnce(deps, view.id, writes, at);
  // The first version is saved either way, so its message goes out either way.
  const after = () => sendNew(deps, actor, path, { ...data, id });
  return same ? { after } : { errors: { title: FIRST_SAVED }, after };
}

type HistoryEvent = { id: string; action: string; personId: string; summary: string };

async function historyOf(deps: Deps, taskId: string) {
  const events = await deps.store.query(`tasks/${taskId}/history`, []);
  return events.map(({ id, data }) => ({ ...data, id }) as HistoryEvent);
}

async function saveDone(deps: Deps, actor: Actor, view: any): Promise<FormResult> {
  const press = readPress(parseJson(view.private_metadata));
  if (!press) return { errors: { link: NO_TASK } };
  const proofId = `slack-${view.id}`;
  const saved = (task: Task) => ({ after: () => finishMessage(deps, task, press) });

  const [found, history] = await Promise.all([readTask(deps, press.id), historyOf(deps, press.id)]);
  // This form was already saved, and is being sent again.
  if (found?.task.proofId === proofId) return saved(found.task);
  const checked = check(deps, actor, found);
  if ("refused" in checked) return { errors: { link: checked.refused } };

  const { task, version } = checked;
  const link = view.state?.values?.link?.value?.value ?? "";
  const writes = finishTask(task, version, actor.id, link, proofId, history, deps.now().toISOString());
  if (!writes) return { errors: { link: "Paste a full https link to the finished work." } };
  if ((await deps.store.commit(writes)) === "ok") return saved(task);
  const again = await readTask(deps, press.id);
  return again?.task.proofId === proofId ? saved(again.task) : { errors: { link: CHANGED } };
}

/** Whoever gave the task, else Hari Om, else Abhay. Never the person who is stuck. */
function helperFor(deps: Deps, actor: Actor, giver: string | undefined): string | undefined {
  const order = [personOf(giver ?? ""), "hari-om", "abhay"].filter((id) => id !== actor.id);
  return order.find((id) => slackIdOf(deps.config.people, id));
}

/** Who signed the "created" event, or asked for the task. Unknown is fine: the note matters more. */
async function giverOf(deps: Deps, task: Task, history: HistoryEvent[]): Promise<string | undefined> {
  const created = history.find((event) => event.action === "created");
  if (created || !task.inboxId) return created?.personId;
  try {
    return (await deps.store.get(`inbox/${task.inboxId}`))?.data.raisedBy;
  } catch (error) {
    logFailure("request giver", error);
    return undefined;
  }
}

async function saveStuck(deps: Deps, actor: Actor, view: any): Promise<FormResult> {
  const press = readPress(parseJson(view.private_metadata));
  if (!press) return { errors: { line: NO_TASK } };
  const line = cleanTyped(view.state?.values?.line?.value?.value ?? "");
  if (!line) return { errors: { line: "Say what is stopping you." } };

  const [found, history] = await Promise.all([readTask(deps, press.id), historyOf(deps, press.id)]);
  if (!found) return { errors: { line: CLOSED } };
  const { task } = found;
  const note = stuckNote(task, actor.id, line, view.id, deps.now().toISOString());
  const { summary } = savedBy(note);
  // A form sent again finds its first note, even when the task has changed since.
  let saved = history.find((event) => note.path.endsWith(`/${event.id}`))?.summary;
  if (saved === undefined) {
    const checked = check(deps, actor, found);
    if ("refused" in checked) return { errors: { line: checked.refused } };
    if ((await deps.store.commit([note])) === "ok") saved = summary;
    else saved = (await deps.store.get(note.path))?.data.summary;
    // A busy database also answers "conflict", and then nothing is saved.
    if (saved === undefined) throw new StoreDown("nothing saved");
  }
  const text = `${actor.name} is stuck on ${task.title}: ${saved.replace(/^Stuck: /, "")}`;
  const after = async () => sendStuck(deps, actor, view.id, await giverOf(deps, task, history), text);
  return saved === summary ? { after } : { errors: { line: NOTE_SAVED }, after };
}

async function sendStuck(deps: Deps, actor: Actor, viewId: string, giver: string | undefined, text: string): Promise<void> {
  const { people } = deps.config;
  const helper = helperFor(deps, actor, giver);
  const slackId = helper && slackIdOf(people, helper);
  if (!slackId) return tell(deps, actor.slackId, NOBODY_TOLD);
  await sendOrAdmit(deps, actor, nameOf(people, helper), sendStuckNote(deps, viewId, helper, actor.name, text));
}
