import type { Config } from "./config.ts";
import type { Deps } from "./send.ts";
import { SlackError } from "./slack.ts";
import { StoreDown, type Doc, type Where, type Write } from "./store.ts";

/* Stand-ins for Firestore and Slack. Only the tests import this file. */

export const config: Config = {
  signingSecret: "test-secret",
  botToken: "test-token",
  google: { client_email: "worker@example.com", private_key: "none", project_id: "demo" },
  team: "T1",
  people: {
    UABHAY: { id: "abhay", name: "Abhay Sample" },
    UHARI: { id: "hari-om", name: "Hari Om Sample" },
    USHRI: { id: "shrishti", name: "Shrishti Sample" },
    UMAY: { id: "mayank", name: "Mayank Sample" },
    UMAY2: { id: "mayank", name: "Mayank Sample" },
    UGAU: { id: "gaurav", name: "Gaurav Sample" },
  },
};

/** Firestore in memory, with its rules for `mustExist`, `version` and all or nothing. */
export class FakeStore {
  docs = new Map<string, Doc>();
  commits: Write[][] = [];
  reads = 0;
  /** Every call, as Firestore would count them. */
  requests = 0;
  down = false;
  hang = false;
  private reach = () => {};
  /** Settles once a call is left hanging. Declared after `reach`, which it sets. */
  readonly reached = new Promise<void>((resolve) => (this.reach = resolve));
  /** Paths that cannot be read. */
  broken = new Set<string>();
  /** Runs once, just before the next commit, as another writer would. */
  meanwhile: (() => void) | null = null;
  private clock = 0;

  put(path: string, data: object) {
    this.docs.set(path, { data: structuredClone(data), version: `v${++this.clock}` });
  }

  patch(path: string, data: object) {
    this.put(path, { ...this.docs.get(path)?.data, ...data });
  }

  data(path: string): any {
    return this.docs.get(path)?.data;
  }

  paths(prefix: string): string[] {
    return [...this.docs.keys()].filter((path) => path.startsWith(prefix));
  }

  private async answer() {
    this.requests++;
    if (this.hang) {
      this.reach();
      await new Promise(() => {});
    }
    await Promise.resolve();
    if (this.down) throw new StoreDown("down");
  }

  async get(path: string): Promise<Doc | null> {
    this.reads++;
    await this.answer();
    if (this.broken.has(path)) throw new StoreDown("broken");
    return structuredClone(this.docs.get(path) ?? null);
  }

  async getMany(paths: string[]): Promise<(Doc | null)[]> {
    if (paths.length === 0) return [];
    this.reads++;
    await this.answer();
    return paths.map((path) => structuredClone(this.docs.get(path) ?? null));
  }

  async query(collection: string, where: Where[], orderBy?: string, limit?: number): Promise<(Doc & { id: string })[]> {
    this.reads++;
    await this.answer();
    if (this.broken.has(collection)) throw new StoreDown("broken");
    const found = this.paths(`${collection}/`)
      .filter((path) => path.split("/").length === collection.split("/").length + 1)
      .map((path) => ({ id: path.split("/").pop()!, ...structuredClone(this.docs.get(path)!) }))
      .filter(({ data }) => where.every(([field, op, value]) => {
        if (op === "EQUAL") return data[field] === value;
        // As in Firestore, a document without the field is never found.
        return data[field] !== undefined && (op === "LESS_THAN" ? data[field] < value : data[field] >= value);
      }));
    if (orderBy) found.sort((a, b) => (a.data[orderBy] < b.data[orderBy] ? -1 : Number(a.data[orderBy] > b.data[orderBy])));
    return found.slice(0, limit);
  }

  async commit(writes: Write[]): Promise<"ok" | "conflict"> {
    await this.answer();
    const meanwhile = this.meanwhile;
    this.meanwhile = null;
    meanwhile?.();
    const stale = writes.some(({ path, mustExist, version }) => {
      const doc = this.docs.get(path);
      if (version !== undefined) return doc?.version !== version;
      return mustExist !== undefined && mustExist !== Boolean(doc);
    });
    if (stale) return "conflict";
    for (const write of writes) {
      if ("remove" in write) this.docs.delete(write.path);
      else if ("set" in write) this.put(write.path, write.set);
      else this.patch(write.path, write.patch);
    }
    this.commits.push(writes);
    return "ok";
  }
}

type Call = { method: string; body: any };

export function setup() {
  const store = new FakeStore();
  const calls: Call[] = [];
  const waiting: Promise<unknown>[] = [];
  const failing = new Set<string>();
  const failingOnce = new Set<string>();
  /** What Slack answers when it fails. "unreachable" means it may have worked. */
  const slackError = { text: "channel_not_found" };
  const clock = { now: new Date("2026-12-29T04:00:00.000Z") }; // a Tuesday
  const deps: Deps = {
    config,
    store,
    now: () => clock.now,
    later: (work) => void waiting.push(work),
    slack: async (method, body: any) => {
      calls.push({ method, body });
      if (failingOnce.delete(method) || failing.has(method)) throw new SlackError(slackError.text);
      if (method === "chat.postMessage") return { ok: true, channel: `D-${body.channel}`, ts: `1800000000.00000${calls.length}` };
      return { ok: true, view: { id: "V-opened" } };
    },
  };
  return {
    store,
    calls,
    failing,
    failingOnce,
    slackError,
    clock,
    deps,
    /** Waits for everything given to `later`, including what that work adds. */
    settle: async () => {
      while (waiting.length) await waiting.shift();
    },
    called: (method: string) => calls.filter((call) => call.method === method).map((call) => call.body),
  };
}

export type Setup = ReturnType<typeof setup>;

export const task = (fields: object = {}) => ({
  id: "t1", title: "Sample banner", ownerId: "mayank", givenDate: "2026-12-28", dueDate: "2027-01-01",
  status: "open", lane: "todo", closedAt: null, longTerm: false, flagAfterDays: null, note: "", brand: "skybox",
  inboxId: null, startedAt: null, doneBy: null, doneByKind: null, proofId: null, proofCheck: null, checker: null,
  via: "slack", dropped: false, createdAt: "2026-12-28T04:00:00.000Z", updatedAt: "2026-12-28T04:00:00.000Z",
  ...fields,
});
