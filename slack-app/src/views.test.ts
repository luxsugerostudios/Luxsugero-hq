import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InboxItem, Task } from "../../src/lib/types.ts";
import {
  doneForm,
  formErrors,
  morningList,
  noticeView,
  readForm,
  requestMessage,
  stuckForm,
  taskForm,
  taskMessage,
} from "./views.ts";

const HQ = "https://luxsugerostudios.github.io/Luxsugero-hq/#board";
const today = "2026-12-29";
const people = {
  U1: { id: "hari-om", name: "Sample Head" },
  U2: { id: "mayank", name: "Sample Intern" },
  U3: { id: "mayank", name: "Sample Intern" },
};

const task = (fields: Partial<Task> = {}): Task => ({
  id: "t1", title: "Sample banner", ownerId: "mayank", givenDate: "2026-12-20", dueDate: "2027-01-01",
  status: "open", lane: "todo", closedAt: null, longTerm: false, flagAfterDays: null, note: "", brand: "skybox",
  inboxId: null, startedAt: null, doneBy: null, doneByKind: null, proofId: null, proofCheck: null,
  checker: null, via: "hq", createdAt: "2026-12-20T04:00:00.000Z", updatedAt: "2026-12-20T04:00:00.000Z",
  ...fields,
});

const block = (view: any, id: string) => view.blocks.find((item: any) => item.block_id === id);
const buttons = (message: any) => message.blocks.flatMap((item: any) => (item.type === "actions" ? item.elements : []));
const labels = (message: any) => buttons(message).map((item: any) => item.text.text);
/** Every piece of text shown, in order. */
const shown = (blocks: any[]) =>
  blocks.flatMap((item: any) => (item.text ? [item.text.text] : (item.elements ?? []).map((part: any) => part.text))).join("\n");

describe("taskForm", () => {
  it("opens blank with the five inputs", () => {
    const view: any = taskForm({}, people, today);
    assert.equal(view.type, "modal");
    assert.equal(view.callback_id, "task_create");
    assert.deepEqual(view.blocks.map((item: any) => item.block_id), ["title", "owner", "due", "brand", "note"]);
    assert.ok(view.blocks.every((item: any) => item.element.action_id === "value"));
    assert.deepEqual(view.blocks.map((item: any) => item.optional === true), [false, false, false, true, true]);
    assert.ok(view.blocks.every((item: any) => !("initial_value" in item.element) && !("initial_option" in item.element) && !("initial_date" in item.element)));
    assert.equal(block(view, "title").element.max_length, 180);
    assert.equal(block(view, "note").element.max_length, 2000);
    for (const label of [view.title, view.submit, view.close]) assert.ok(label.text.length <= 24);
  });

  it("lists each person once and the four brands", () => {
    const view = taskForm({}, people, today);
    assert.deepEqual(block(view, "owner").element.options.map((item: any) => item.value), ["hari-om", "mayank"]);
    assert.deepEqual(
      block(view, "brand").element.options.map((item: any) => item.text.text),
      ["Stays", "Skybox", "Forest & Hills", "Braj Murliwala"],
    );
  });

  it("fills in what was read", () => {
    const view = taskForm({ title: "Sample banner", ownerId: "mayank", dueDate: today, brand: "fh", note: "Blue" }, people, today);
    assert.equal(block(view, "title").element.initial_value, "Sample banner");
    assert.equal(block(view, "owner").element.initial_option.value, "mayank");
    assert.equal(block(view, "due").element.initial_date, today);
    assert.equal(block(view, "brand").element.initial_option.value, "fh");
    assert.equal(block(view, "note").element.initial_value, "Blue");
  });

  it("leaves out values that are not valid", () => {
    const view = taskForm({ title: "", ownerId: "gaurav", dueDate: "2026-12-28", brand: null, note: "" }, people, today);
    assert.ok(view);
    for (const id of ["title", "owner", "due", "brand", "note"]) {
      const { element } = block(view, id);
      assert.ok(!("initial_value" in element) && !("initial_option" in element) && !("initial_date" in element), id);
    }
  });
});

describe("doneForm and stuckForm", () => {
  it("asks for the proof link and shows the folder when known", () => {
    const folder = "https://drive.google.com/drive/folders/sample-folder-id";
    const view: any = doneForm("meta-1", "Sample <banner>", folder);
    assert.equal(view.callback_id, "task_done");
    assert.equal(view.private_metadata, "meta-1");
    assert.equal(block(view, "link").element.action_id, "value");
    assert.ok(JSON.stringify(view.blocks).includes(`<${folder}|`));
    assert.ok(!JSON.stringify(doneForm("meta-1", "Sample", null)).includes("drive.google"));
    assert.deepEqual(view.blocks[0].text, { type: "plain_text", text: "Sample <banner>" });
  });

  it("asks for one line", () => {
    const view: any = stuckForm("meta-2", "Sample banner");
    assert.equal(view.callback_id, "task_stuck");
    assert.equal(view.private_metadata, "meta-2");
    assert.equal(block(view, "line").element.action_id, "value");
    assert.equal(block(view, "line").element.max_length, 500);
    for (const label of [view.title, view.submit, view.close]) assert.ok(label.text.length <= 24);
  });
});

describe("taskMessage", () => {
  it("shows giver, title, date, brand, buttons and the HQ link", () => {
    const message: any = taskMessage(task(), "Abhay Sample", "new");
    const text = shown(message.blocks);
    assert.ok(text.startsWith("New task from Abhay\nSample banner\nDue Friday, 1 January · Skybox"), text);
    assert.ok(text.includes(`<${HQ}|Open in HQ>`));
    assert.equal(message.text, "New task from Abhay: Sample banner");
    assert.deepEqual(labels(message), ["Start", "Done", "I'm stuck"]);
    assert.deepEqual(buttons(message).map((item: any) => item.action_id), ["task_start", "task_done", "task_stuck"]);
    assert.ok(buttons(message).every((item: any) => item.value === "t1"));
  });

  it("drops Start once doing", () => {
    assert.deepEqual(labels(taskMessage(task(), "Abhay", "doing")), ["Done", "I'm stuck"]);
  });

  it("says it is done and has no buttons", () => {
    const message: any = taskMessage(task(), "Abhay", "done");
    assert.deepEqual(labels(message), []);
    assert.match(shown(message.blocks), /This task is done\./);
  });

  it("keeps the buttons on a task just accepted", () => {
    const message: any = taskMessage(task(), "Abhay", "accepted");
    assert.ok(shown(message.blocks).startsWith("You accepted a task from Abhay\n"));
    assert.deepEqual(labels(message), ["Start", "Done", "I'm stuck"]);
  });

  it("names the year only when it is far off", () => {
    assert.match(shown((taskMessage(task({ dueDate: "2028-01-01" }), "Abhay", "new") as any).blocks), /Due Saturday, 1 January 2028/);
    assert.match(shown((taskMessage(task({ dueDate: null, brand: null }), "Abhay", "new") as any).blocks), /\nNo due date\n/);
  });

  it("reads an impossible due date as none", () => {
    for (const dueDate of ["2026-13-01", "2026-02-31", "soon"]) {
      assert.match(shown(taskMessage(task({ dueDate }), "Sample Head", "new").blocks as any[]), /No due date/);
    }
  });

  it("escapes Slack markup in the title", () => {
    const message: any = taskMessage(task({ title: "Price < cost & <!channel>" }), "Abhay", "new");
    const safe = "Price &lt; cost &amp; &lt;!channel&gt;";
    assert.ok(shown(message.blocks).includes(safe));
    assert.ok(message.text.includes(safe));
  });

  it("stays inside Slack's section limit", () => {
    const message: any = taskMessage(task({ title: "&".repeat(4000) }), "Abhay", "new");
    assert.ok(message.blocks[0].text.text.length <= 3000);
  });
});

describe("requestMessage", () => {
  const item: InboxItem = {
    id: "r1", title: "Sample <quote>", details: "", raisedBy: "mayank", assignees: ["gaurav"], dueDate: "2027-01-01",
    brand: "braj", status: "new", response: null, note: null, taskId: null,
    createdAt: "2026-12-29T04:00:00.000Z", updatedAt: "2026-12-29T04:00:00.000Z",
  };

  it("offers Accept", () => {
    const message: any = requestMessage("r1", item, "Sample Intern", "new");
    const text = shown(message.blocks);
    assert.ok(text.startsWith("New request from Sample\nSample &lt;quote&gt;\nDue Friday, 1 January · Braj Murliwala"), text);
    assert.ok(text.includes(`<${HQ}|Open in HQ>`));
    assert.equal(message.text, "New request from Sample: Sample &lt;quote&gt;");
    assert.deepEqual(buttons(message).map((b: any) => [b.text.text, b.action_id, b.value]), [["Accept", "request_accept", "r1"]]);
  });

  it("has no Accept button without a date", () => {
    const message: any = requestMessage("r1", { ...item, dueDate: null }, "Sample", "new");
    assert.deepEqual(labels(message), []);
    assert.match(shown(message.blocks), /No due date/);
  });

  it("has no Accept button with an impossible date", () => {
    const item = { title: "Sample", dueDate: "2026-13-01", brand: null, createdAt: "2026-12-29T04:00:00.000Z" } as InboxItem;
    assert.deepEqual(labels(requestMessage("r1", item, "Sample Head", "new")), []);
  });

  it("has no button once accepted", () => {
    const message: any = requestMessage("r1", item, "Sample", "accepted");
    assert.deepEqual(labels(message), []);
    assert.match(shown(message.blocks), /You accepted this\./);
  });
});

describe("morningList", () => {
  const list = (tasks: Task[]) => morningList(tasks, "mayank", today) as any[];
  const due = (id: string, dueDate: string | null, fields: Partial<Task> = {}) =>
    task({ id, title: `Task ${id}`, dueDate, ...fields });

  it("shows late, then today, then three more by date", () => {
    const text = shown(list([
      due("e", "2027-01-05"), due("d", "2027-01-04"), due("today", today), due("c", "2027-01-02"),
      due("b", "2027-01-01"), due("late", "2026-12-27"), due("old", null),
    ]));
    assert.equal(text, [
      "*Your tasks today*",
      "Task old\nLate, no due date",
      "Task late\nLate since 27 December",
      "Task today\nDue today",
      "Task b\nDue Friday, 1 January",
      "Task c\nDue Saturday, 2 January",
      "Task d\nDue Monday, 4 January",
      `<${HQ}|Open in HQ>`,
    ].join("\n"));
  });

  it("is null when there is nothing to show", () => {
    assert.equal(list([]), null);
    assert.equal(list([
      due("a", today, { ownerId: "gaurav" }),
      due("b", today, { status: "done" }),
      due("c", "2026-12-01", { status: "done", dropped: true }),
    ]), null);
  });

  it("lists a task with an impossible date as having none", () => {
    const list = [
      task({ title: "Bad", dueDate: "2026-13-01", givenDate: "2026-12-28" }),
      task({ title: "Old bad", dueDate: "2025-02-31", givenDate: "2026-12-01" }),
      task({ title: "Good", dueDate: today }),
    ];
    const text = shown(morningList(list, "mayank", today)!);
    for (const line of ["Bad\nNo due date", "Old bad\nLate, no due date", "Good\nDue today"]) assert.ok(text.includes(line), text);
  });

  it("shows 20 late tasks and counts the rest", () => {
    const late = Array.from({ length: 24 }, (_, i) => due(`n${i}`, "2026-12-01"));
    const blocks = list(late);
    assert.equal(shown(blocks).match(/Late since/g)!.length, 20);
    assert.ok(shown(blocks).includes("and 4 more in HQ"));
  });

  it("stays inside Slack's 50 blocks", () => {
    const many = (date: string) => Array.from({ length: 40 }, (_, i) => due(`${date}-${i}`, date));
    assert.ok(list([...many("2026-12-01"), ...many(today), ...many("2027-01-01")]).length <= 50);
  });

  it("escapes titles", () => {
    assert.ok(shown(list([due("x", today, { title: "A < B & C > D" })])).includes("A &lt; B &amp; C &gt; D"));
  });
});

describe("readForm", () => {
  const values = {
    title: { value: { type: "plain_text_input", value: " Sample banner " } },
    owner: { value: { type: "static_select", selected_option: { value: "mayank" } } },
    due: { value: { type: "datepicker", selected_date: "2027-01-01" } },
    brand: { value: { type: "static_select", selected_option: { value: "fh" } } },
    note: { value: { type: "plain_text_input", value: "Blue" } },
  };

  it("reads what was filled in", () => {
    assert.deepEqual(readForm(values), { title: "Sample banner", ownerId: "mayank", dueDate: "2027-01-01", brand: "fh", note: "Blue" });
  });

  it("reads empty inputs as empty", () => {
    const empty = {
      title: { value: { value: null } },
      owner: { value: { selected_option: null } },
      due: { value: { selected_date: null } },
      brand: { value: {} },
      note: { value: {} },
    };
    assert.deepEqual(readForm(empty), { title: "", ownerId: "", dueDate: "", brand: null, note: "" });
  });
});

describe("noticeView", () => {
  it("shows one line and nothing to submit", () => {
    const view: any = noticeView("Moved <away>");
    assert.equal(view.blocks[0].text.text, "Moved <away>");
    assert.equal(view.blocks[0].text.type, "plain_text");
    assert.ok(!("submit" in view));
  });
});

describe("formErrors", () => {
  const good = { title: "Sample", ownerId: "mayank", dueDate: today, brand: null, note: "" };

  it("passes a full form due today", () => {
    assert.deepEqual(formErrors(good, today), {});
  });

  it("names what is missing", () => {
    assert.deepEqual(formErrors({ ...good, title: "@", ownerId: "", dueDate: "" }, today), {
      title: "Add a title.",
      owner: "Pick a person.",
      due: "Pick a date.",
    });
  });

  it("takes a title of typed brackets", () => {
    assert.deepEqual(formErrors({ ...good, title: "<>" }, today), {});
  });

  it("refuses a past date", () => {
    assert.deepEqual(formErrors({ ...good, dueDate: "2026-12-28" }, today), { due: "Pick today or a later date." });
  });
});
