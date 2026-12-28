import assert from "node:assert/strict";
import test from "node:test";
import { checkerFor, personOf } from "./proof.ts";

test("a flagged proof goes to whoever assigned the task", () => {
  assert.equal(checkerFor("mayank", [{ action: "created", personId: "hari-om" }]), "hari-om");
  assert.equal(checkerFor("mayank", [{ action: "created", personId: "founder" }]), "abhay");
});

test("without an assigner it goes to the department head, then operations", () => {
  assert.equal(checkerFor("mayank", []), "shrishti");
  assert.equal(checkerFor("gaurav", []), "hari-om");
  assert.equal(checkerFor("intikhab", []), "hari-om");
  assert.equal(checkerFor("dept-content", []), "hari-om");
});

test("nobody checks their own proof", () => {
  assert.equal(checkerFor("mayank", [{ action: "accepted", personId: "mayank" }]), "shrishti");
  assert.equal(checkerFor("hari-om", [{ action: "created", personId: "hari-om" }]), "abhay");
  assert.equal(personOf("mayank"), "mayank");
});
