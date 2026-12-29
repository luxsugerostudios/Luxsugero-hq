import type { GoogleKey } from "./config.ts";

const FIRESTORE = "https://firestore.googleapis.com/v1";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/datastore";
const TIME_LIMIT_MS = 2000;
const EARLY_MS = 5 * 60 * 1000;

type Condition = { mustExist?: boolean; version?: string };
/** `set` replaces the whole document. `patch` changes only the keys it names. */
export type Write = ({ path: string; set: object } | { path: string; patch: object } | { path: string; remove: true }) & Condition;

export type Where = [field: string, op: "EQUAL" | "GREATER_THAN_OR_EQUAL" | "LESS_THAN", value: string];

/** `version` is the document's last update time. */
export type Doc = { data: any; version: string };

/** HQ could not be reached, or refused. The message is logged, so it is only ever our own fixed text. */
export class StoreDown extends Error {}

function encode(value: unknown): object {
  if (value === null) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  // A Date or a missing list item would be saved as something else, without a word.
  if (Object.prototype.toString.call(value) !== "[object Object]") throw new TypeError("cannot save this kind of value");
  return { mapValue: { fields: encodeFields(value as object) } };
}

/** Keys with no value are left out, as in JSON. */
function defined(data: object): [string, unknown][] {
  return Object.entries(data).filter(([, value]) => value !== undefined);
}

function encodeFields(data: object): Record<string, object> {
  return Object.fromEntries(defined(data).map(([key, value]) => [key, encode(value)]));
}

function decode(value: any): any {
  if ("nullValue" in value) return null;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("arrayValue" in value) return (value.arrayValue.values ?? []).map(decode);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields);
  return Object.values(value)[0];
}

function decodeFields(fields: Record<string, any> = {}): any {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));
}

const toDoc = (found: any): Doc => ({ data: decodeFields(found.fields), version: found.updateTime });

/** Names with other characters, such as "hari-om", must be quoted. */
function fieldPath(name: string): string {
  return /^[A-Za-z_]\w*$/.test(name) ? name : `\`${name.replace(/[\\`]/g, "\\$&")}\``;
}

function toWrite(write: Write, name: string): object {
  if ("remove" in write) return { delete: name };
  const data = "set" in write ? write.set : write.patch;
  const { mustExist, version } = write;
  return {
    update: { name, fields: encodeFields(data) },
    ...("patch" in write && { updateMask: { fieldPaths: defined(data).map(([key]) => fieldPath(key)) } }),
    ...(version !== undefined
      ? { currentDocument: { updateTime: version } }
      : mustExist !== undefined && { currentDocument: { exists: mustExist } }),
  };
}

/** A streamed answer can fail part way and still say 200. */
function whole(rows: any[], action: string): any[] {
  if (rows.some((row) => row.error)) throw new StoreDown(`${action}: broken answer`);
  return rows;
}

function structuredQuery(collectionId: string, where: Where[], orderBy?: string, limit?: number): object {
  const filters = where.map(([field, op, value]) => ({
    fieldFilter: { field: { fieldPath: fieldPath(field) }, op, value: encode(value) },
  }));
  return {
    from: [{ collectionId }],
    ...(filters.length === 1 && { where: filters[0] }),
    ...(filters.length > 1 && { where: { compositeFilter: { op: "AND", filters } } }),
    ...(orderBy && { orderBy: [{ field: { fieldPath: fieldPath(orderBy) }, direction: "ASCENDING" }] }),
    ...(limit !== undefined && { limit }),
  };
}

function base64url(bytes: Uint8Array): string {
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

const encodePart = (part: object) => base64url(new TextEncoder().encode(JSON.stringify(part)));

/** The signed claim Google trades for an access token. */
async function signedClaim(google: GoogleKey): Promise<string> {
  const pem = google.private_key.replace(/-----[^-]+-----|\s/g, "");
  const der = Uint8Array.from(atob(pem), (char) => char.charCodeAt(0));
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("pkcs8", der, algorithm, false, ["sign"]);
  const iat = Math.floor(Date.now() / 1000);
  const claims = { iss: google.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
  const unsigned = `${encodePart({ alg: "RS256", typ: "JWT" })}.${encodePart(claims)}`;
  const signature = await crypto.subtle.sign(algorithm.name, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64url(new Uint8Array(signature))}`;
}

/** Firestore over REST. Keep one Store to reuse its Google token. */
export class Store {
  private google: GoogleKey;
  private fetchFn: typeof fetch;
  private emulator: boolean;
  private base: string;
  private database: string;
  private token = { value: "", until: 0 };

  /** A `baseUrl` means the emulator, which takes "owner" in place of a Google sign-in. */
  constructor(google: GoogleKey, fetchFn: typeof fetch, baseUrl?: string) {
    this.google = google;
    this.fetchFn = fetchFn;
    this.emulator = baseUrl !== undefined;
    this.base = baseUrl ?? FIRESTORE;
    this.database = `projects/${google.project_id}/databases/(default)/documents`;
  }

  /** Asks as `getMany` does: a plain read says "not found" for a wrong project too. */
  async get(path: string): Promise<Doc | null> {
    return (await this.getMany([path]))[0];
  }

  /** Reads many documents in one call, in the order asked for. */
  async getMany(paths: string[]): Promise<(Doc | null)[]> {
    if (paths.length === 0) return [];
    const names = paths.map((path) => this.name(path));
    const { status, body } = await this.call(`${this.url()}:batchGet`, { documents: names });
    if (status !== 200) throw new StoreDown(`getMany: http ${status}`);
    const byName = new Map<string, Doc | null>();
    for (const { found, missing } of whole(body, "getMany")) {
      if (found) byName.set(found.name, toDoc(found));
      if (missing) byName.set(missing, null);
    }
    return names.map((name) => {
      const doc = byName.get(name);
      // Only Firestore saying "missing" means there is no document.
      if (doc === undefined) throw new StoreDown("getMany: short answer");
      return doc;
    });
  }

  /** `collection` may be nested, such as "tasks/ID/history". */
  async query(
    collection: string,
    where: Where[],
    orderBy?: string,
    limit?: number,
  ): Promise<(Doc & { id: string })[]> {
    const parts = collection.split("/");
    const collectionId = parts.pop()!;
    const query = { structuredQuery: structuredQuery(collectionId, where, orderBy, limit) };
    const { status, body } = await this.call(`${this.url(parts.join("/"))}:runQuery`, query);
    if (status !== 200) throw new StoreDown(`query: http ${status}`);
    return whole(body, "query")
      .filter((row: any) => row.document)
      .map(({ document }: any) => ({ id: document.name.split("/").pop(), ...toDoc(document) }));
  }

  /** All the writes or none. "conflict" means a document was not as expected. */
  async commit(writes: Write[]): Promise<"ok" | "conflict"> {
    const { status, body } = await this.call(`${this.url()}:commit`, {
      writes: writes.map((write) => toWrite(write, this.name(write.path))),
    });
    if (status === 200) return "ok";
    const expected = writes.some((write) => write.mustExist === true || write.version !== undefined);
    const stale = status === 400 && body?.error?.status === "FAILED_PRECONDITION";
    if (status === 409 || stale || (status === 404 && expected)) return "conflict";
    throw new StoreDown(`commit: http ${status}`);
  }

  private name(path: string): string {
    if (path.split("/").includes("")) throw new TypeError("a path has an empty part");
    return `${this.database}/${path}`;
  }

  private url(path = ""): string {
    const tail = path && `/${path.split("/").map(encodeURIComponent).join("/")}`;
    return `${this.base}/${this.database}${tail}`;
  }

  /** One request, signed in. The time limit covers the sign-in too. */
  private async call(url: string, body: object): Promise<{ status: number; body: any }> {
    const signal = AbortSignal.timeout(TIME_LIMIT_MS);
    // Workers refuses a fetch that is called as a method.
    const send = this.fetchFn;
    try {
      const token = await this.accessToken(signal);
      const response = await send(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      return { status: response.status, body: await response.json() };
    } catch (error) {
      if (error instanceof StoreDown) throw error;
      // The cause is dropped: it can quote the key or a document.
      throw new StoreDown("HQ did not answer");
    }
  }

  private async accessToken(signal: AbortSignal): Promise<string> {
    if (this.emulator) return "owner";
    if (Date.now() < this.token.until) return this.token.value;
    const send = this.fetchFn;
    const grant_type = "urn:ietf:params:oauth:grant-type:jwt-bearer";
    const response = await send(TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({ grant_type, assertion: await signedClaim(this.google) }),
      signal,
    });
    const answer: any = await response.json();
    if (!response.ok || !answer.access_token) throw new StoreDown("sign-in refused");
    this.token = { value: answer.access_token, until: Date.now() + answer.expires_in * 1000 - EARLY_MS };
    return this.token.value;
  }
}
