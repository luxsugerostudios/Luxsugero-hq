import test from "node:test";
import assert from "node:assert/strict";
import { Store, StoreDown } from "./store.ts";

const rsa = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const pair = await crypto.subtle.generateKey(rsa, true, ["sign", "verify"]);
const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
const label = "PRIVATE KEY";
const google = {
  client_email: "worker@example.com",
  private_key: `-----BEGIN ${label}-----\n${der.match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`,
  project_id: "demo",
};

const ROOT = "projects/demo/databases/(default)/documents";
const API = `https://firestore.googleapis.com/v1/${ROOT}`;

type Call = { url: string; method: string; body: any; headers: Headers; signal: AbortSignal };
type Reply = [status: number, body: unknown];

/** Answers Google sign-in itself and hands every database call to `reply`. */
function fake(reply: (call: Call) => Reply | Promise<Reply> = () => [200, {}]) {
  const calls: Call[] = [];
  const tokens: Call[] = [];
  const fetchFn = async function (this: unknown, url: unknown, init: RequestInit = {}) {
    // Workers throws "Illegal invocation" if fetch is called as a method.
    assert.equal(this, undefined);
    const text = init.body ? String(init.body) : "";
    const signIn = String(url) === "https://oauth2.googleapis.com/token";
    const call: Call = {
      url: String(url),
      method: init.method ?? "GET",
      body: signIn ? new URLSearchParams(text) : text ? JSON.parse(text) : null,
      headers: new Headers(init.headers),
      signal: init.signal!,
    };
    if (signIn) {
      tokens.push(call);
      return Response.json({ access_token: `token-${tokens.length}`, expires_in: 3600 });
    }
    calls.push(call);
    const [status, body] = await reply(call);
    return Response.json(body, { status });
  } as typeof fetch;
  return { fetchFn, calls, tokens };
}

const found = (path: string, fields: object) => ({ name: `${ROOT}/${path}`, fields, updateTime: "v1" });

test("signs in with a signed RS256 claim", async () => {
  const { fetchFn, calls, tokens } = fake();
  await new Store(google, fetchFn).commit([]);
  const form = tokens[0].body as URLSearchParams;
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [header, claims, signature] = form.get("assertion")!.split(".");
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
  assert.deepEqual(read(header), { alg: "RS256", typ: "JWT" });
  const { iat, exp, ...rest } = read(claims);
  assert.deepEqual(rest, {
    iss: "worker@example.com",
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
  });
  assert.equal(exp - iat, 3600);
  const signed = new TextEncoder().encode(`${header}.${claims}`);
  assert.ok(await crypto.subtle.verify(rsa.name, pair.publicKey, Buffer.from(signature, "base64url"), signed));
  assert.equal(calls[0].headers.get("authorization"), "Bearer token-1");
});

test("uses one token until 5 minutes before it expires", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const { fetchFn, calls, tokens } = fake();
  const store = new Store(google, fetchFn);
  await store.commit([]);
  now = 3_299_000;
  await store.commit([]);
  assert.equal(tokens.length, 1);
  now = 3_300_000;
  await store.commit([]);
  assert.equal(tokens.length, 2);
  assert.equal(calls[2].headers.get("authorization"), "Bearer token-2");
});

test("a base URL means the emulator, with no sign-in", async () => {
  const { fetchFn, calls, tokens } = fake();
  await new Store(google, fetchFn, "http://127.0.0.1:8080/v1").commit([]);
  assert.equal(tokens.length, 0);
  assert.equal(calls[0].url, `http://127.0.0.1:8080/v1/${ROOT}:commit`);
  assert.equal(calls[0].headers.get("authorization"), "Bearer owner");
});

test("values survive a round trip", async () => {
  const data = {
    title: "Café",
    dueDate: null,
    longTerm: false,
    flagAfterDays: 3,
    share: 0.5,
    attachments: [{ url: "https://example.com", tags: [] }],
    meta: { by: { id: "a" }, none: {} },
  };
  let saved: object = {};
  const { fetchFn } = fake((call) => {
    if (call.url.endsWith(":batchGet")) return [200, [{ found: found("tasks/t1", saved) }]];
    saved = call.body.writes[0].update.fields;
    return [200, {}];
  });
  const store = new Store(google, fetchFn);
  await store.commit([{ path: "tasks/t1", set: { ...data, skipped: undefined } }]);
  assert.deepEqual(await store.get("tasks/t1"), { data, version: "v1" });
});

test("writes set, patch and their conditions", async () => {
  const { fetchFn, calls } = fake();
  const result = await new Store(google, fetchFn).commit([
    { path: "tasks/a", set: { n: 1 } },
    { path: "tasks/b", patch: { lane: "done", "hari-om": true, skipped: undefined }, mustExist: true },
    { path: "tasks/c", set: {}, mustExist: false },
    { path: "tasks/d", patch: { lane: "todo" }, version: "v7", mustExist: true },
  ]);
  assert.equal(result, "ok");
  assert.equal(calls[0].url, `${API}:commit`);
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body.writes, [
    { update: { name: `${ROOT}/tasks/a`, fields: { n: { integerValue: "1" } } } },
    {
      update: {
        name: `${ROOT}/tasks/b`,
        fields: { lane: { stringValue: "done" }, "hari-om": { booleanValue: true } },
      },
      updateMask: { fieldPaths: ["lane", "`hari-om`"] },
      currentDocument: { exists: true },
    },
    { update: { name: `${ROOT}/tasks/c`, fields: {} }, currentDocument: { exists: false } },
    {
      update: { name: `${ROOT}/tasks/d`, fields: { lane: { stringValue: "todo" } } },
      updateMask: { fieldPaths: ["lane"] },
      currentDocument: { updateTime: "v7" },
    },
  ]);
});

test("a failed precondition is a conflict", async () => {
  const plain = { path: "tasks/a", set: {} };
  const refused = (status: number, code: string, write: object = plain) => {
    const { fetchFn } = fake(() => [status, { error: { status: code } }]);
    return new Store(google, fetchFn).commit([plain, write as typeof plain]);
  };
  assert.equal(await refused(409, "ALREADY_EXISTS"), "conflict");
  assert.equal(await refused(400, "FAILED_PRECONDITION"), "conflict");
  assert.equal(await refused(404, "NOT_FOUND", { ...plain, mustExist: true }), "conflict");
  assert.equal(await refused(404, "NOT_FOUND", { ...plain, version: "v1" }), "conflict");
  await assert.rejects(refused(404, "NOT_FOUND"), StoreDown);
  await assert.rejects(refused(404, "NOT_FOUND", { ...plain, mustExist: false }), StoreDown);
  await assert.rejects(refused(400, "INVALID_ARGUMENT"), StoreDown);
  await assert.rejects(refused(403, "PERMISSION_DENIED"), StoreDown);
});

test("get returns null for a missing document", async () => {
  const { fetchFn, calls } = fake(() => [200, [{ missing: `${ROOT}/tasks/a b` }]]);
  assert.equal(await new Store(google, fetchFn).get("tasks/a b"), null);
  assert.deepEqual(calls[0].body, { documents: [`${ROOT}/tasks/a b`] });
});

test("a wrong project is an error, not a missing document", async () => {
  const { fetchFn } = fake(() => [404, { error: { status: "NOT_FOUND" } }]);
  await assert.rejects(new Store(google, fetchFn).get("tasks/a"), { message: "getMany: http 404" });
});

test("removes a document, and finds old ones", async () => {
  const { fetchFn, calls } = fake((call) => [200, call.url.endsWith(":commit") ? {} : []]);
  const store = new Store(google, fetchFn);
  assert.equal(await store.commit([{ path: "slackState/a", remove: true }]), "ok");
  assert.deepEqual(calls[0].body.writes, [{ delete: `${ROOT}/slackState/a` }]);
  await store.query("slackState", [["at", "LESS_THAN", "2026"]]);
  assert.equal(calls[1].body.structuredQuery.where.fieldFilter.op, "LESS_THAN");
});

test("refuses values and paths it cannot save as they are", async () => {
  const { fetchFn, calls } = fake();
  const store = new Store(google, fetchFn);
  for (const value of [new Date(0), NaN, Infinity, [undefined]]) {
    await assert.rejects(store.commit([{ path: "tasks/a", set: { value } }]), TypeError);
  }
  await assert.rejects(store.commit([{ path: "tasks/", set: {} }]), TypeError);
  await assert.rejects(store.get("tasks//a"), TypeError);
  assert.equal(calls.length, 0);
});

test("getMany reads in one call and keeps the order asked for", async () => {
  const { fetchFn, calls } = fake(() => [
    200,
    [{ missing: `${ROOT}/tasks/gone` }, { found: found("tasks/a", { n: { integerValue: "1" } }) }],
  ]);
  const store = new Store(google, fetchFn);
  assert.deepEqual(await store.getMany(["tasks/a", "tasks/gone"]), [{ data: { n: 1 }, version: "v1" }, null]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${API}:batchGet`);
  assert.deepEqual(calls[0].body, { documents: [`${ROOT}/tasks/a`, `${ROOT}/tasks/gone`] });
  assert.deepEqual(await store.getMany([]), []);
  assert.equal(calls.length, 1);
});

test("getMany refuses a short or broken answer", async () => {
  const read = (rows: object[]) => new Store(google, fake(() => [200, rows]).fetchFn).getMany(["tasks/a", "tasks/b"]);
  const a = { found: found("tasks/a", {}) };
  const b = { missing: `${ROOT}/tasks/b` };
  await assert.rejects(read([a, b, { error: { code: 503 } }]), down);
  await assert.rejects(read([a]), down);
  await assert.rejects(read([]), down);
});

test("query refuses an error inside its answer", async () => {
  const rows = [{ document: found("tasks/a", {}) }, { error: { code: 503 } }];
  const { fetchFn } = fake(() => [200, rows]);
  await assert.rejects(new Store(google, fetchFn).query("tasks", []), down);
});

test("query filters, orders and limits", async () => {
  const { fetchFn, calls } = fake(() => [
    200,
    [{ document: found("tasks/a", { status: { stringValue: "open" } }) }, { readTime: "r" }],
  ]);
  const store = new Store(google, fetchFn);
  const rows = await store.query(
    "tasks",
    [["status", "EQUAL", "open"], ["updatedAt", "GREATER_THAN_OR_EQUAL", "2026"]],
    "updatedAt",
    5,
  );
  assert.deepEqual(rows, [{ id: "a", data: { status: "open" }, version: "v1" }]);
  assert.equal(calls[0].url, `${API}:runQuery`);
  const filter = (field: string, op: string, value: string) => ({
    fieldFilter: { field: { fieldPath: field }, op, value: { stringValue: value } },
  });
  assert.deepEqual(calls[0].body.structuredQuery, {
    from: [{ collectionId: "tasks" }],
    where: {
      compositeFilter: {
        op: "AND",
        filters: [filter("status", "EQUAL", "open"), filter("updatedAt", "GREATER_THAN_OR_EQUAL", "2026")],
      },
    },
    orderBy: [{ field: { fieldPath: "updatedAt" }, direction: "ASCENDING" }],
    limit: 5,
  });
});

test("query reaches a nested collection", async () => {
  const { fetchFn, calls } = fake(() => [200, [{ readTime: "r" }]]);
  assert.deepEqual(await new Store(google, fetchFn).query("tasks/t1/history", []), []);
  assert.equal(calls[0].url, `${API}/tasks/t1:runQuery`);
  assert.deepEqual(calls[0].body.structuredQuery, { from: [{ collectionId: "history" }] });
});

const down = (error: Error) => {
  assert.ok(error instanceof StoreDown);
  assert.equal(error.cause, undefined);
  assert.doesNotMatch(`${error.message}`, /token-|secret|PRIVATE/);
  return true;
};

test("a 500 throws StoreDown from every operation", async () => {
  const { fetchFn } = fake(() => [500, { error: { message: "secret" } }]);
  const store = new Store(google, fetchFn);
  await assert.rejects(store.get("tasks/a"), down);
  await assert.rejects(store.getMany(["tasks/a"]), down);
  await assert.rejects(store.query("tasks", []), down);
  await assert.rejects(store.commit([{ path: "tasks/a", set: { note: "secret" } }]), down);
});

test("a failed sign-in or a bad key throws StoreDown", async () => {
  const refused = (async () => Response.json({ error: "secret" }, { status: 400 })) as typeof fetch;
  const signIn = new Store(google, refused).get("tasks/a");
  await assert.rejects(signIn, down);
  await assert.rejects(signIn, { message: "sign-in refused" });
  const { fetchFn } = fake();
  await assert.rejects(new Store({ ...google, private_key: "secret" }, fetchFn).get("tasks/a"), down);
});

test("gives up after 2 seconds, sign-in included", async () => {
  // Never answers; the timer only keeps the test process alive.
  const hang = (call: Call) =>
    new Promise<Reply>((_, reject) => {
      const alive = setTimeout(() => reject(new Error("no time limit")), 10_000);
      call.signal.addEventListener("abort", () => {
        clearTimeout(alive);
        reject(call.signal.reason);
      });
    });
  const { fetchFn, calls, tokens } = fake(hang);
  const started = Date.now();
  await assert.rejects(new Store(google, fetchFn).get("tasks/a"), down);
  const took = Date.now() - started;
  assert.ok(took >= 1900 && took < 3000, `took ${took} ms`);
  assert.equal(tokens[0].signal, calls[0].signal);
});
