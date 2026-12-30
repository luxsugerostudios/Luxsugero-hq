import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InboxItem, Task } from "../../src/lib/types.ts";
import {
  acceptRequest,
  actorOf,
  canAssign,
  finishTask,
  newRequest,
  newTask,
  startTask,
  stuckNote,
  type Form,
} from "./writes.ts";

const now = "2026-12-29T04:00:00.000Z";
const today = "2026-12-29";
const form: Form = { title: "Sample banner for the fair", ownerId: "mayank", dueDate: "2027-01-01", brand: "skybox", note: "Blue one" };

const task = (fields: Partial<Task> = {}): Task => ({
  id: "t1", title: "Sample banner", ownerId: "mayank", givenDate: "2026-12-20", dueDate: "2027-01-01",
  status: "open", lane: "todo", closedAt: null, longTerm: false, flagAfterDays: null, note: "", brand: null,
  inboxId: null, startedAt: null, doneBy: null, doneByKind: null, proofId: null, proofCheck: null,
  checker: null, via: "hq", createdAt: "2026-12-20T04:00:00.000Z", updatedAt: "2026-12-20T04:00:00.000Z",
  ...fields,
});

const data = (write: any) => write.set ?? write.patch;

describe("canAssign", () => {
  it("lets each assigner give to anyone", () => {
    for (const id of ["abhay", "hari-om", "shrishti"]) assert.ok(canAssign(id, "gaurav"));
  });

  it("lets anyone else give only to themselves", () => {
    assert.ok(canAssign("mayank", "mayank"));
    assert.ok(!canAssign("mayank", "gaurav"));
  });
});

describe("actorOf", () => {
  it("signs abhay as founder and leaves others alone", () => {
    assert.equal(actorOf("abhay"), "founder");
    assert.equal(actorOf("mayank"), "mayank");
  });
});

describe("newTask", () => {
  const [made, event, ...rest] = newTask("t9", form, "abhay", now, today);

  it("creates a task with every field HQ writes", () => {
    assert.equal(made.path, "tasks/t9");
    assert.equal(made.mustExist, false);
    assert.deepEqual(data(made), {
      id: "t9", title: "Sample banner for the fair", ownerId: "mayank", givenDate: today, dueDate: "2027-01-01",
      status: "open", lane: "todo", closedAt: null, longTerm: false, flagAfterDays: null, note: "Blue one",
      brand: "skybox", inboxId: null, startedAt: null, doneBy: null, doneByKind: null, proofId: null,
      proofCheck: null, checker: null, via: "slack", dropped: false, createdAt: now, updatedAt: now,
    });
  });

  it("logs who gave it, signing abhay as founder", () => {
    assert.equal(event.path, "tasks/t9/history/t9-created");
    assert.deepEqual(data(event), { personId: "founder", action: "created", summary: "Gave the task in Slack", at: now });
    assert.equal(rest.length, 0);
  });

  it("stores no @ and no email", () => {
    const dirty = { ...form, title: "Ask @studio", note: "mail a@b.co" };
    const [write] = newTask("t9", dirty, "hari-om", now, today);
    assert.equal(data(write).title, "Ask studio");
    assert.equal(data(write).note, "mail (email removed)");
  });

  it("keeps typed angle brackets", () => {
    const typed = { ...form, title: "Check a < b and c > d", note: "if x < y or y > z" };
    const [write] = newTask("t9", typed, "hari-om", now, today);
    assert.equal(data(write).title, typed.title);
    assert.equal(data(write).note, typed.note);
  });

  it("keeps the title within 180 characters after cleaning", () => {
    const long = { ...form, title: `${"x".repeat(170)} a@b.co` };
    assert.equal(data(newTask("t9", long, "hari-om", now, today)[0]).title.length, 180);
  });
});

describe("newRequest", () => {
  it("writes the inbox fields HQ writes, with the note as details", () => {
    const writes = newRequest("r1", { ...form, ownerId: "gaurav", note: "see @studio" }, "abhay", now);
    assert.deepEqual(writes, [{
      path: "inbox/r1",
      set: {
        title: "Sample banner for the fair", details: "see studio", raisedBy: "founder", assignees: ["gaurav"],
        dueDate: "2027-01-01", brand: "skybox", status: "new", response: null, note: null, taskId: null,
        createdAt: now, updatedAt: now,
      },
      mustExist: false,
    }]);
  });
});

describe("acceptRequest", () => {
  const item: InboxItem = {
    id: "r1", title: "Sample quote", details: "For the fair", raisedBy: "mayank", assignees: ["abhay"],
    dueDate: "2027-01-04", brand: "fh", status: "new", response: null, note: null, taskId: null,
    createdAt: now, updatedAt: now,
  };
  const [made, inbox, event] = acceptRequest(item, "v1", "abhay", now, today)!;

  it("makes one task for the request, due when the request is", () => {
    assert.equal(made.path, "tasks/slack-accept-r1");
    assert.equal(made.mustExist, false);
    const { title, ownerId, dueDate, brand, inboxId, note, via } = data(made);
    assert.deepEqual(
      { title, ownerId, dueDate, brand, inboxId, note, via },
      { title: "Sample quote", ownerId: "abhay", dueDate: "2027-01-04", brand: "fh", inboxId: "r1", note: "For the fair", via: "slack" },
    );
  });

  it("cleans the title and details, and cuts the title", () => {
    const dirty = { ...item, title: `Ask @studio ${"x".repeat(200)}`, details: "a < b and c > d, mail a@b.co" };
    const { title, note } = data(acceptRequest(dirty, "v1", "abhay", now, today)![0]);
    assert.ok(title.startsWith("Ask studio x"));
    assert.equal(title.length, 180);
    assert.equal(note, "a < b and c > d, mail (email removed)");
  });

  it("refuses a request with no date", () => {
    assert.equal(acceptRequest({ ...item, dueDate: null }, "v1", "abhay", now, today), null);
  });

  it("marks the request picked up only if it has not changed", () => {
    assert.deepEqual(inbox, {
      path: "inbox/r1",
      patch: { status: "picked_up", taskId: "slack-accept-r1", updatedAt: now },
      version: "v1",
    });
  });

  it("logs the acceptance", () => {
    assert.equal(event.path, "tasks/slack-accept-r1/history/slack-accept-r1-accepted");
    assert.deepEqual(data(event), { personId: "founder", action: "accepted", summary: "Accepted from the main bucket", at: now });
  });
});

describe("startTask", () => {
  it("moves it to Doing and stamps the start", () => {
    const [patch, event] = startTask(task(), "v1", "mayank", now);
    assert.equal(patch.path, "tasks/t1");
    assert.equal(patch.version, "v1");
    assert.equal(data(patch).lane, "doing");
    assert.equal(data(patch).startedAt, now);
    assert.ok(!("dropped" in data(patch)));
    assert.match(event.path, /^tasks\/t1\/history\/t1-/);
    assert.deepEqual(data(event), { personId: "mayank", action: "status", summary: "Moved to Doing", at: now });
  });

  it("keeps an earlier start and clears dropped", () => {
    const started = "2026-12-21T04:00:00.000Z";
    const [patch] = startTask(task({ startedAt: started, status: "done", dropped: true }), "v1", "mayank", now);
    assert.equal(data(patch).startedAt, started);
    assert.equal(data(patch).dropped, false);
  });

  it("names the event the same way when repeated", () => {
    const path = () => startTask(task(), "v1", "mayank", now)[1].path;
    assert.equal(path(), path());
  });
});

describe("finishTask", () => {
  const url = "https://example.com/work/final-banner";
  const history = [{ action: "created", personId: "founder" }];
  const finish = (link: string, fields: Partial<Task> = {}, actor = "hari-om") =>
    finishTask(task(fields), "v1", actor, link, "p1", history, now);

  it("files the proof, closes the task and logs it together", () => {
    const [proof, patch, event, ...rest] = finish(url)!;
    assert.equal(rest.length, 0);
    assert.deepEqual(proof, {
      path: "attachments/p1",
      set: { id: "p1", parentType: "task", parentId: "t1", name: "Proof: final-banner", url, addedBy: "hari-om", addedAt: now },
      mustExist: false,
    });
    assert.equal(patch.path, "tasks/t1");
    assert.equal(patch.version, "v1");
    assert.deepEqual(data(patch), {
      status: "done", lane: "done", closedAt: now, updatedAt: now, doneBy: "mayank", doneByKind: "person",
      proofId: "p1", proofCheck: "pending", checker: "abhay",
    });
    assert.deepEqual(data(event), { personId: "hari-om", action: "status", summary: "Marked done with proof", at: now });
  });

  it("puts no link on the task or its history", () => {
    const [, patch, event] = finish(url)!;
    assert.ok(!JSON.stringify([data(patch), data(event)]).includes("example.com"));
  });

  it("credits whoever pressed when the task has no real owner", () => {
    assert.equal(data(finish(url, { ownerId: "unassigned" }, "abhay")![1]).doneBy, "abhay");
  });

  it("clears dropped", () => {
    assert.equal(data(finish(url, { dropped: true })![1]).dropped, false);
  });

  it("keeps an @ in the link but not in the name, which is cut to 120", () => {
    const [proof] = finish(`https://example.com/@${"n".repeat(200)}`)!;
    assert.ok(data(proof).url.includes("@"));
    assert.equal(data(proof).name, `Proof: ${"n".repeat(113)}`);
  });

  it("refuses a bad or too long link", () => {
    for (const bad of ["http://example.com/a", "javascript:alert(1)", "done", "", `https://example.com/${"a".repeat(800)}`]) {
      assert.equal(finish(bad), null, bad);
    }
  });
});

describe("stuckNote", () => {
  it("writes only a history event, cleaned", () => {
    const write = stuckNote(task(), "abhay", "waiting on @studio", "V1", now);
    assert.equal(write.path, "tasks/t1/history/t1-stuck-V1");
    assert.equal(write.mustExist, false);
    assert.deepEqual(data(write), { personId: "founder", action: "stuck", summary: "Stuck: waiting on studio", at: now });
  });
});
