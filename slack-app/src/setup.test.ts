import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TEAM } from "../../src/lib/team.ts";
import { MORNING_CRON, SYNC_CRON } from "./timer.ts";

const PLACEHOLDER = "https://YOUR-WORKER-ADDRESS";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const manifest = () => JSON.parse(read("manifest.json"));
/** Kept without comments, so it reads as plain JSON. */
const wrangler = () => JSON.parse(read("wrangler.jsonc"));

test("the app asks Slack only to take commands and send messages", () => {
  const { oauth_config, settings } = manifest();
  assert.deepEqual(oauth_config.scopes, { bot: ["commands", "chat:write"] });
  assert.equal(settings.event_subscriptions, undefined);
});

test("/task and the buttons go to the Worker's two addresses", () => {
  const { features, settings } = manifest();
  const [command, ...others] = features.slash_commands;
  assert.deepEqual(others, []);
  assert.equal(command.command, "/task");
  assert.equal(command.url, `${PLACEHOLDER}/slack/command`);
  assert.equal(command.should_escape, true);
  assert.equal(settings.interactivity.is_enabled, true);
  assert.equal(settings.interactivity.request_url, `${PLACEHOLDER}/slack/interact`);
});

test("the message shortcut is the one the Worker answers", () => {
  const [shortcut] = manifest().features.shortcuts;
  assert.equal(shortcut.name, "Make this a task");
  assert.equal(shortcut.type, "message");
  assert.equal(shortcut.callback_id, "make_task");
});

test("no real address is saved in the manifest", () => {
  const text = read("manifest.json");
  assert.deepEqual(text.match(/[a-z]+:\/\/[^\s"]+/gi), [`${PLACEHOLDER}/slack/command`, `${PLACEHOLDER}/slack/interact`]);
  assert.doesNotMatch(text, /\b[\w-]+\.(?:dev|com|app|net|org|io|in)\b/i);
});

test("Cloudflare runs the two timers the Worker knows", () => {
  assert.deepEqual(wrangler().triggers.crons, [SYNC_CRON, MORNING_CRON]);
});

test("no secret is set in wrangler.jsonc", () => {
  assert.equal(wrangler().vars, undefined);
  assert.doesNotMatch(read("wrangler.jsonc"), /SLACK_SIGNING_SECRET|SLACK_BOT_TOKEN|GOOGLE_KEY|SLACK_TEAM/);
});

test("the guide lists HQ ids that HQ knows, the three who can assign among them", () => {
  const listed = [...read("README.md").matchAll(/^\| `([a-z-]+)` \|/gm)].map((row) => row[1]);
  const known = new Set(TEAM.map((person) => person.id));
  assert.deepEqual(listed.filter((id) => !known.has(id)), []);
  for (const id of ["abhay", "hari-om", "shrishti"]) assert.ok(listed.includes(id), id);
});
