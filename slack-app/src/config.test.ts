import test from "node:test";
import assert from "node:assert/strict";
import { readConfig } from "./config.ts";

const google = { client_email: "worker@example.com", private_key: "first\nsecond\n", project_id: "demo" };
const people = { U1: { id: "hari-om", name: "Hari Om Mishra" } };
const env = {
  SLACK_SIGNING_SECRET: "signing",
  SLACK_BOT_TOKEN: "bot",
  GOOGLE_KEY: JSON.stringify(google),
  SLACK_TEAM: JSON.stringify({ team: "T1", people }),
};

test("reads the four secrets", () => {
  assert.deepEqual(readConfig(env), {
    config: { signingSecret: "signing", botToken: "bot", google, team: "T1", people },
    missing: [],
  });
});

test("names each missing secret", () => {
  for (const name of Object.keys(env)) {
    assert.deepEqual(readConfig({ ...env, [name]: undefined }), { config: null, missing: [name] });
    assert.deepEqual(readConfig({ ...env, [name]: "" }), { config: null, missing: [name] });
  }
  assert.deepEqual(readConfig({}).missing, Object.keys(env));
});

test("bad JSON counts as missing and is never echoed", () => {
  const result = readConfig({ ...env, SLACK_TEAM: "{hidden-team", GOOGLE_KEY: "{hidden-key" });
  assert.deepEqual(result, { config: null, missing: ["GOOGLE_KEY", "SLACK_TEAM"] });
});

test("JSON of the wrong shape counts as missing", () => {
  const badKeys = ["null", "[]", JSON.stringify({ ...google, private_key: undefined })];
  for (const GOOGLE_KEY of badKeys) {
    assert.deepEqual(readConfig({ ...env, GOOGLE_KEY }).missing, ["GOOGLE_KEY"]);
  }
  const badTeams = [
    "null",
    JSON.stringify({ people }),
    JSON.stringify({ team: "T1" }),
    JSON.stringify({ team: "T1", people: [] }),
    JSON.stringify({ team: "T1", people: { U1: { id: "hari-om" } } }),
  ];
  for (const SLACK_TEAM of badTeams) {
    assert.deepEqual(readConfig({ ...env, SLACK_TEAM }).missing, ["SLACK_TEAM"]);
  }
});
