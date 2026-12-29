import assert from "node:assert/strict";
import test from "node:test";
import {
  closedThisWeek,
  daysOpen,
  diffDays,
  isCarriedForward,
  isLate,
  isOverdue,
  weekBounds,
} from "./dates.ts";

test("10 Nov to 15 Nov is 5 days and overdue", () => {
  assert.equal(diffDays("2026-11-10", "2026-11-15"), 5);
  assert.equal(daysOpen("2026-11-10", "2026-11-15"), 5);
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-15"), true);
  assert.equal(isCarriedForward("open", "2026-11-10", "2026-11-15"), true);
});

test("day 3 is carried but not overdue", () => {
  assert.equal(diffDays("2026-11-10", "2026-11-13"), 3);
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-13"), false);
  assert.equal(isCarriedForward("open", "2026-11-10", "2026-11-13"), true);
});

test("day 4 is overdue", () => {
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-14"), true);
});

test("a task given today is not carried or overdue", () => {
  assert.equal(daysOpen("2026-11-10", "2026-11-10"), 0);
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-10"), false);
  assert.equal(isCarriedForward("open", "2026-11-10", "2026-11-10"), false);
});

test("a long-term task without a custom day count flags after 7 days", () => {
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-16", null, true), false);
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-17", null, true), false);
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-18", null, true), true);
});

test("flagAfterDays replaces the 3-day overdue line", () => {
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-15", 7), false);
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-17", 7), false);
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-18", 7), true);
  assert.equal(isOverdue("open", "2026-11-10", "2026-11-14", null), true);
  assert.equal(isOverdue("done", "2026-11-10", "2026-11-20", 7), false);
});

test("done tasks are never overdue", () => {
  assert.equal(isOverdue("done", "2026-11-10", "2026-11-20"), false);
  assert.equal(isCarriedForward("done", "2026-11-10", "2026-11-20"), false);
});

test("week bounds are Monday through Sunday", () => {
  assert.deepEqual(weekBounds("2026-11-15"), {
    start: "2026-11-09",
    end: "2026-11-15",
  });
  assert.deepEqual(weekBounds("2026-11-16"), {
    start: "2026-11-16",
    end: "2026-11-22",
  });
});

test("closed this week uses the Kolkata calendar day", () => {
  assert.equal(
    closedThisWeek("done", "2026-11-12T10:00:00.000Z", "2026-11-15"),
    true,
  );
  assert.equal(
    closedThisWeek("done", "2026-11-08T10:00:00.000Z", "2026-11-15"),
    false,
  );
  assert.equal(closedThisWeek("done", null, "2026-11-15"), false);
  assert.equal(
    closedThisWeek("open", "2026-11-12T10:00:00.000Z", "2026-11-15"),
    false,
  );
});

test("a due date decides lateness, however long the task has been open", () => {
  const task = { status: "open", givenDate: "2026-12-18", dueDate: "2027-01-16", flagAfterDays: null, longTerm: false };
  assert.equal(isLate(task, "2026-12-29"), false);
  assert.equal(isLate(task, "2027-01-16"), false);
  assert.equal(isLate(task, "2027-01-17"), true);
  assert.equal(isLate({ ...task, flagAfterDays: 3 }, "2026-12-29"), false);
  assert.equal(isLate({ ...task, givenDate: "2026-12-28", dueDate: "2026-12-28", longTerm: true }, "2026-12-29"), true);
  assert.equal(isLate({ ...task, status: "done" }, "2027-02-01"), false);
});

test("a task with no due date is late by how long it has been open", () => {
  const task = { status: "open", givenDate: "2026-12-20", dueDate: null, flagAfterDays: null, longTerm: false };
  assert.equal(isLate(task, "2026-12-23"), false);
  assert.equal(isLate(task, "2026-12-24"), true);
  assert.equal(isLate({ ...task, longTerm: true }, "2026-12-27"), false);
  assert.equal(isLate({ ...task, dueDate: "" }, "2026-12-24"), true);
});
