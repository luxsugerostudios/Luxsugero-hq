const MAX_AGE_SECONDS = 300;
const TIME_LIMIT_MS = 2000;

/** Slack said no, or did not answer. The message is Slack's error code, never its free text. "unreachable" means the call may have worked. */
export class SlackError extends Error {}

/** True when Slack signed this request within the last five minutes. */
export async function verifySlack(input: {
  body: string;
  timestamp: string | null;
  signature: string | null;
  secret: string;
  nowSeconds: number;
}): Promise<boolean> {
  const { body, timestamp, signature, secret, nowSeconds } = input;
  const hex = /^v0=([0-9a-f]{64})$/.exec(signature ?? "")?.[1];
  if (!hex || !/^\d+$/.test(timestamp ?? "")) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_AGE_SECONDS) return false;

  const bytes = (text: string) => new TextEncoder().encode(text);
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", bytes(secret), algorithm, false, ["verify"]);
  const sent = new Uint8Array(hex.match(/../g)!.map((pair) => parseInt(pair, 16)));
  return crypto.subtle.verify("HMAC", key, sent, bytes(`v0:${timestamp}:${body}`));
}

/** The error reaches the logs, so anything but a plain code is dropped. */
function errorCode(error: unknown): string {
  return typeof error === "string" && /^[a-z0-9_]{1,60}$/.test(error) ? error : "other";
}

/** Calls one Slack Web API method. */
export async function slackCall(
  token: string,
  method: string,
  body: object,
  fetchFn: typeof fetch = fetch,
  timeLimitMs = TIME_LIMIT_MS,
): Promise<any> {
  let status: number;
  let answer: any;
  try {
    const response = await fetchFn(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeLimitMs),
    });
    status = response.status;
    answer = await response.json().catch(() => null);
  } catch {
    throw new SlackError("unreachable");
  }
  // Slack took the call, but its answer was cut off.
  if (!answer && status === 200) throw new SlackError("unreachable");
  if (!answer?.ok) throw new SlackError(answer?.error ? errorCode(answer.error) : `http_${status}`);
  return answer;
}
