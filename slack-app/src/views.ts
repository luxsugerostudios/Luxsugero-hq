import { isLate } from "../../src/lib/dates.ts";
import { BRAND_IDS, type BrandId, type InboxItem, type Task } from "../../src/lib/types.ts";
import { cleanTyped, cutText, cutTitle, type Linked, type People } from "./text.ts";
import type { Form } from "./writes.ts";

export type Block = object;

const HQ_LINK = "<https://luxsugerostudios.github.io/Luxsugero-hq/#board|Open in HQ>";
const BRAND_LABEL: Record<BrandId, string> = {
  stays: "Stays",
  skybox: "Skybox",
  fh: "Forest & Hills",
  braj: "Braj Murliwala",
};
export const NOTE_LIMIT = 2000;
const LINE_LIMIT = 500;
const LINK_LIMIT = 800;
const SECTION_LIMIT = 3000;
/** HQ can hold longer titles than Slack can show. Escaping can make one five times longer. */
const SHOWN_TITLE = 500;
/** Late tasks, and tasks due today, in one morning list. Slack allows 50 blocks. */
const LIST_LIMIT = 20;
const SOON_LIMIT = 3;

const plain = (text: string) => ({ type: "plain_text", text });
const section = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text } });
const context = (text: string): Block => ({ type: "context", elements: [{ type: "mrkdwn", text }] });

/** Plain text, ready to put in a Slack message. */
export function escapeText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const shownTitle = (title: string) => escapeText(cutText(title, SHOWN_TITLE));

const firstName = (name: string) => name.trim().split(/\s+/)[0];

// Kept, because building a formatter is slow.
const MONTH = new Intl.DateTimeFormat("en-IN", { month: "long", timeZone: "UTC" });
const WEEKDAY = new Intl.DateTimeFormat("en-IN", { weekday: "long", timeZone: "UTC" });

/** The due date, or null when there is none or it is not a real day. */
function dueOf({ dueDate }: { dueDate: string | null }): string | null {
  const time = Date.parse(`${dueDate}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === dueDate ? dueDate : null;
}

/** "1 January". The year is added only when it is more than one from today's. */
function dayMonth(iso: string, today: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  const text = `${date.getUTCDate()} ${MONTH.format(date)}`;
  const year = date.getUTCFullYear();
  return Math.abs(year - Number(today.slice(0, 4))) > 1 ? `${text} ${year}` : text;
}

/** "Friday, 1 January". */
function longDay(iso: string, today: string): string {
  return `${WEEKDAY.format(new Date(`${iso}T00:00:00Z`))}, ${dayMonth(iso, today)}`;
}

function input(id: string, label: string, element: object, optional = false): Block {
  return { type: "input", block_id: id, label: plain(label), element: { action_id: "value", ...element }, optional };
}

function modal(callbackId: string, title: string, submit: string, blocks: Block[], meta?: string) {
  return {
    type: "modal",
    callback_id: callbackId,
    ...(meta !== undefined && { private_metadata: meta }),
    title: plain(title),
    submit: plain(submit),
    close: plain("Cancel"),
    blocks,
  };
}

const option = (value: string, text: string) => ({ text: plain(text), value });

/** A list to pick from, with the value already chosen when it is on the list. */
function select(options: ReturnType<typeof option>[], value: string | null | undefined) {
  const chosen = options.find((item) => item.value === value);
  return { type: "static_select", options, ...(chosen && { initial_option: chosen }) };
}

function textBox(limit: number, value = "", multiline = false) {
  return {
    type: "plain_text_input",
    max_length: limit,
    ...(multiline && { multiline }),
    ...(value && { initial_value: value }),
  };
}

export function taskForm(draft: Partial<Form>, people: People, today: string): object {
  // Two Slack IDs can be the same person, who is listed once.
  const byId = new Map<string, Linked>(Object.values(people).map((person) => [person.id, person]));
  const owners = [...byId.values()].map((person) => option(person.id, person.name));
  const brands = BRAND_IDS.map((id) => option(id, BRAND_LABEL[id]));
  const date = draft.dueDate && draft.dueDate >= today ? draft.dueDate : undefined;
  return modal("task_create", "New task", "Create", [
    input("title", "Task", textBox(180, cutTitle(draft.title ?? ""))),
    input("owner", "Who", select(owners, draft.ownerId)),
    input("due", "Due date", { type: "datepicker", ...(date && { initial_date: date }) }),
    input("brand", "Brand", select(brands, draft.brand), true),
    input("note", "Note", textBox(NOTE_LIMIT, cutText(draft.note ?? "", NOTE_LIMIT), true), true),
  ]);
}

/** The task's name at the top of a form. */
const formHeading = (title: string): Block => ({ type: "section", text: plain(cutText(title, SECTION_LIMIT)) });

export function doneForm(meta: string, title: string, folderUrl: string | null): object {
  // These characters would end the Slack link early.
  const folder = folderUrl?.replace(/[<>|]/g, encodeURIComponent);
  const blocks = [
    formHeading(title),
    input("link", "Link to the finished work", textBox(LINK_LIMIT)),
    ...(folder ? [context(`<${folder}|Open the Drive folder> to upload, then copy the file's link.`)] : []),
  ];
  return modal("task_done", "Done", "Mark done", blocks, meta);
}

export function stuckForm(meta: string, title: string): object {
  const blocks = [formHeading(title), input("line", "What is stopping you?", textBox(LINE_LIMIT))];
  return modal("task_stuck", "I'm stuck", "Send", blocks, meta);
}

/** One line in place of a form that no longer applies. */
export function noticeView(text: string): object {
  const blocks = [{ type: "section", text: plain(text) }];
  return { type: "modal", title: plain("Task"), close: plain("Close"), blocks };
}

function button(text: string, actionId: string, value: string) {
  return { type: "button", text: plain(text), action_id: actionId, value };
}

type Item = Pick<Task, "title" | "dueDate" | "brand">;

/** A direct message about one task or request. */
function message(heading: string, item: Item, today: string, extra: string, buttons: object[]) {
  const title = shownTitle(item.title);
  const day = dueOf(item);
  const due = day ? `Due ${longDay(day, today)}` : "No due date";
  const when = item.brand ? `${due} · ${escapeText(BRAND_LABEL[item.brand])}` : due;
  const body = [escapeText(heading), title, when, extra].filter(Boolean).join("\n");
  const actions = buttons.length ? [{ type: "actions", elements: buttons }] : [];
  return { text: `${escapeText(heading)}: ${title}`, blocks: [section(body), ...actions, context(HQ_LINK)] };
}

export function taskMessage(
  task: Task,
  giverName: string,
  state: "new" | "doing" | "done" | "accepted",
): { text: string; blocks: object[] } {
  const giver = firstName(giverName);
  const heading = state === "accepted" ? `You accepted a task from ${giver}` : `New task from ${giver}`;
  const ended = task.dropped ? "This task is closed." : "This task is done.";
  const extra = state === "done" ? ended : "";
  const buttons = [
    ...(state === "doing" ? [] : [button("Start", "task_start", task.id)]),
    button("Done", "task_done", task.id),
    button("I'm stuck", "task_stuck", task.id),
  ];
  // The day it was given stands in for today, to decide whether to name the year.
  return message(heading, task, task.givenDate, extra, state === "done" ? [] : buttons);
}

export function requestMessage(
  id: string,
  item: InboxItem,
  raiserName: string,
  state: "new" | "accepted",
): { text: string; blocks: object[] } {
  const accepted = state === "accepted";
  const extra = accepted ? "You accepted this." : "";
  // A request with no date cannot become a task.
  const buttons = accepted || !dueOf(item) ? [] : [button("Accept", "request_accept", id)];
  return message(`New request from ${firstName(raiserName)}`, item, item.createdAt.slice(0, 10), extra, buttons);
}

/** Tasks with no due date go last, oldest first. */
function byDate(a: Task, b: Task): number {
  return (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.givenDate.localeCompare(b.givenDate);
}

/** Late tasks are ordered by the day they were due, or given. */
const byLateness = (a: Task, b: Task) => (a.dueDate ?? a.givenDate).localeCompare(b.dueDate ?? b.givenDate);

function listed(tasks: Task[], line: (task: Task) => string): Block[] {
  const blocks = tasks.slice(0, LIST_LIMIT).map((task) => section(`${shownTitle(task.title)}\n${line(task)}`));
  const more = tasks.length - LIST_LIMIT;
  return more > 0 ? [...blocks, context(`and ${more} more in HQ`)] : blocks;
}

/** One person's list for the day, or null when there is nothing to show. */
export function morningList(tasks: Task[], personId: string, today: string): Block[] | null {
  // Dropped tasks are closed, so "open" leaves them out too.
  const mine = tasks.filter((task) => task.ownerId === personId && task.status === "open");
  const open = mine.map((task) => ({ ...task, dueDate: dueOf(task) })).sort(byDate);
  if (open.length === 0) return null;
  const late = open.filter((task) => isLate(task, today)).sort(byLateness);
  const rest = open.filter((task) => !late.includes(task));
  const dueToday = rest.filter((task) => task.dueDate === today);
  const soon = rest.filter((task) => task.dueDate !== today).slice(0, SOON_LIMIT);
  return [
    section("*Your tasks today*"),
    ...listed(late, (task) => (task.dueDate ? `Late since ${dayMonth(task.dueDate, today)}` : "Late, no due date")),
    ...listed(dueToday, () => "Due today"),
    ...listed(soon, (task) => (task.dueDate ? `Due ${longDay(task.dueDate, today)}` : "No due date")),
    context(HQ_LINK),
  ];
}

export function readForm(values: any): Form {
  const brand = values.brand?.value?.selected_option?.value;
  return {
    title: (values.title?.value?.value ?? "").trim(),
    ownerId: values.owner?.value?.selected_option?.value ?? "",
    dueDate: values.due?.value?.selected_date ?? "",
    brand: BRAND_IDS.find((id) => id === brand) ?? null,
    note: (values.note?.value?.value ?? "").trim(),
  };
}

/** What is wrong, keyed by the input's block ID. */
export function formErrors(form: Form, today: string): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!cleanTyped(form.title)) errors.title = "Add a title.";
  if (!form.ownerId) errors.owner = "Pick a person.";
  if (!form.dueDate) errors.due = "Pick a date.";
  else if (form.dueDate < today) errors.due = "Pick today or a later date.";
  return errors;
}
