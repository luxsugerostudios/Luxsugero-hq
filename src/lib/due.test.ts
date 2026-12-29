import assert from "node:assert/strict";
import test from "node:test";
import { NO_DATE, dueOf, dueOptions } from "./due.ts";

const days = (today: string) => dueOptions(today).map((row) => row.value);

test("due choices are in date order with no day twice", () => {
  // 2026-12-29 is a Tuesday.
  assert.deepEqual(days("2026-12-29"), ["2026-12-29", "2026-12-30", "2027-01-01", "2027-01-04", "2027-01-05"]);
  // On a Friday, Friday means next week, which is also "in a week".
  assert.deepEqual(days("2027-01-01"), ["2027-01-01", "2027-01-02", "2027-01-04", "2027-01-08"]);
  // On a Sunday, tomorrow is Monday.
  assert.deepEqual(days("2027-01-03"), ["2027-01-03", "2027-01-04", "2027-01-08", "2027-01-10"]);
});

test("no date has to be chosen, and saves as no date", () => {
  assert.equal(dueOf(NO_DATE), null);
  assert.equal(dueOf("2027-01-04"), "2027-01-04");
});
