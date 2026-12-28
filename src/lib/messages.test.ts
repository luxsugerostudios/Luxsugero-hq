import assert from "node:assert/strict";
import { test } from "node:test";
import { directiveToAction, withDirectives } from "./messages.ts";
import type { Directive } from "./types.ts";

const old = (text: string, patch: Partial<Directive> = {}): Directive => ({
  id: "1", agentId: "pm-fh", text, status: "queued", response: null, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z", ...patch,
});

test("old messages keep their meaning in the log", () => {
  const approved = directiveToAction(old("Re: Send 6 emails?\nDecision: Approved"));
  assert.deepEqual([approved.kind, approved.actor, approved.summary, approved.status, approved.note], ["question", "pm-fh", "Send 6 emails?", "approved", null]);
  const replied = directiveToAction(old("Re: Send 6 emails?\nNote: Only two\nfor now"));
  assert.deepEqual([replied.status, replied.note], ["answered", "Only two\nfor now"]);
  const told = directiveToAction(old("Call the vendor", { status: "done", response: "Called" }));
  assert.deepEqual([told.kind, told.target, told.status, told.result], ["instruction", "pm-fh", "done", "Called"]);
  assert.equal(told.private, true);
});

test("a message already in the log is not shown twice", () => {
  const moved = directiveToAction(old("Call the vendor"));
  assert.equal(withDirectives([moved], [old("Call the vendor")]).length, 1);
  assert.equal(withDirectives([], [old("Call the vendor")]).length, 1);
});
