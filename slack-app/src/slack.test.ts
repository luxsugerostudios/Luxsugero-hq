import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { SlackError, slackCall, verifySlack } from "./slack.ts";

const secret = "signing-secret";
const nowSeconds = 1_800_000_000;
const body = "command=%2Ftask&text=caf%C3%A9 ☕";

function signed(timestamp = String(nowSeconds)) {
  const digest = createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
  return { body, timestamp, signature: `v0=${digest}`, secret, nowSeconds };
}

test("accepts Slack's signature", async () => {
  assert.equal(await verifySlack(signed()), true);
  assert.equal(await verifySlack(signed(String(nowSeconds - 300))), true);
});

test("refuses a changed body, a wrong secret or a broken signature", async () => {
  assert.equal(await verifySlack({ ...signed(), body: `${body}x` }), false);
  assert.equal(await verifySlack({ ...signed(), secret: "other" }), false);
  assert.equal(await verifySlack({ ...signed(), signature: "v0=zz" }), false);
  assert.equal(await verifySlack({ ...signed(), signature: signed().signature.slice(0, -2) }), false);
});

test("refuses a missing header", async () => {
  assert.equal(await verifySlack({ ...signed(), signature: null }), false);
  assert.equal(await verifySlack({ ...signed(), timestamp: null }), false);
});

test("refuses a timestamp more than 300 seconds away", async () => {
  assert.equal(await verifySlack(signed(String(nowSeconds - 301))), false);
  assert.equal(await verifySlack(signed(String(nowSeconds + 301))), false);
  assert.equal(await verifySlack(signed("soon")), false);
});

const answer = (status: number, text: string) => async () => new Response(text, { status });

test("posts JSON with the bot token and returns Slack's answer", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const result = await slackCall("bot-token", "chat.postMessage", { channel: "C1" }, async (url, init) => {
    seen.push({ url: String(url), init: init! });
    return new Response('{"ok":true,"ts":"1.2"}');
  });
  assert.deepEqual(result, { ok: true, ts: "1.2" });
  assert.equal(seen[0].url, "https://slack.com/api/chat.postMessage");
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.body, '{"channel":"C1"}');
  assert.equal(new Headers(seen[0].init.headers).get("authorization"), "Bearer bot-token");
  assert.match(new Headers(seen[0].init.headers).get("content-type")!, /^application\/json/);
  assert.ok(seen[0].init.signal);
});

test("throws Slack's error text, without the token", async () => {
  const cases: [typeof fetch, string][] = [
    [answer(200, '{"ok":false,"error":"channel_not_found"}'), "channel_not_found"],
    [answer(500, "<html>"), "http_500"],
    // Only a plain code may reach the logs.
    [answer(200, '{"ok":false,"error":"no user a@b.co in Sample banner"}'), "other"],
    [answer(200, JSON.stringify({ ok: false, error: "x".repeat(61) })), "other"],
    [answer(200, '{"ok":false,"error":"bad\\nline"}'), "other"],
    [answer(200, '{"ok":false,"error":{"text":"Sample banner"}}'), "other"],
    // It answered, but the rest never came, so the call may have worked.
    [answer(200, '{"ok":tr'), "unreachable"],
    [async () => { throw new Error("bot-token leaked"); }, "unreachable"],
  ];
  for (const [fetchFn, expected] of cases) {
    await assert.rejects(slackCall("bot-token", "views.open", {}, fetchFn), (error: Error) => {
      assert.ok(error instanceof SlackError);
      assert.equal(error.message, expected);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test("waits two seconds, or as long as it is told", async () => {
  const waits = mock.method(AbortSignal, "timeout");
  const ok = answer(200, '{"ok":true}');
  await slackCall("bot-token", "views.open", {}, ok);
  await slackCall("bot-token", "views.open", {}, ok, 10_000);
  assert.deepEqual(waits.mock.calls.map((call) => call.arguments), [[2000], [10_000]]);
  mock.restoreAll();
});
