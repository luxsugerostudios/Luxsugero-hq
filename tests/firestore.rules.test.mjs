import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { before, beforeEach, after } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { ACTION_KINDS, canApprove, decisionFields, recordReport } from "../orchestrator/core/actions.mjs";
import { completionFields, laneFields } from "../orchestrator/core/proof.ts";

const FOUNDER = "luxsugerostudios@gmail.com";
const HARI = "hari.om@example.com";
const DEBO = "debo@example.com";
const SHRISHTI = "shrishti@example.com";
const EMPTY = "empty@example.com";
const GUEST = "guest@example.com";
const STAMP = "2026-11-16T04:30:00.000Z";

let env;

function task(id, ownerId, extra = {}) {
  return {
    id,
    title: "Layout",
    ownerId,
    givenDate: "2026-11-10",
    dueDate: null,
    status: "open",
    closedAt: null,
    longTerm: false,
    flagAfterDays: null,
    note: "",
    brand: null,
    inboxId: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

function inbox(extra = {}) {
  return {
    title: "Need a layout",
    details: "Pending layouts",
    raisedBy: "debo",
    assignees: ["debo"],
    dueDate: null,
    brand: null,
    status: "new",
    response: null,
    note: null,
    taskId: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

function authed(email, verified = true) {
  return env.authenticatedContext(email.replace(/[^a-z]/g, ""), {
    email,
    email_verified: verified,
  });
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-luxsugero",
    firestore: {
      rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"),
    },
  });
});

after(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "config/roles"), {
      admins: [FOUNDER, HARI, SHRISHTI],
      members: {
        [HARI]: "hari-om",
        [DEBO]: "debo",
        [SHRISHTI]: "shrishti",
        [EMPTY]: "",
      },
    });
    await setDoc(doc(db, "tasks/t-debo"), task("t-debo", "debo"));
    await setDoc(doc(db, "tasks/t-shrishti"), task("t-shrishti", "shrishti"));
    await setDoc(doc(db, "inbox/in-debo"), inbox());
    await setDoc(doc(db, "inbox/in-hq"), inbox({ assignees: ["HQ"] }));
    await setDoc(doc(db, "inbox/in-shri"), inbox({ raisedBy: "shrishti", assignees: ["shrishti"] }));
    await setDoc(doc(db, "directives/d1"), {
      id: "d1",
      agentId: "hq-main",
      text: "Private instruction",
      status: "queued",
      response: null,
      createdAt: STAMP,
      updatedAt: STAMP,
    });
    await setDoc(doc(db, "private/vault/leads/SKY-PT-01"), {
      code: "SKY-PT-01",
      name: "Hidden Person",
      source: "Sample",
      note: "",
    });
    await setDoc(doc(db, "leads/SKY-PT-01"), {
      code: "SKY-PT-01",
      brand: "skybox",
      stage: "contacted",
      temperature: "warm",
      country: "PT",
      lastContactAt: "2026-11-12",
      createdAt: STAMP,
      updatedAt: STAMP,
    });
    await setDoc(doc(db, "tasks/t-debo/history/h1"), {
      personId: "debo",
      action: "created",
      summary: "Opened",
      at: STAMP,
    });
    await setDoc(doc(db, "pipeline/skybox"), {
      brand: "skybox",
      source: "kraya",
      account: "Skyboxbylux",
      stages: [{ name: "New Lead", count: 2 }],
      total: 2,
      syncedAt: STAMP,
    });
  });
});

test("the public can read leads, not tasks, inbox, history, directives or private names", async () => {
  const db = env.unauthenticatedContext().firestore();
  for (const outside of [db, authed(GUEST).firestore(), authed(EMPTY).firestore()]) {
    await assertFails(getDoc(doc(outside, "tasks/t-debo")));
    await assertFails(getDocs(collection(outside, "tasks")));
    await assertFails(getDocs(collection(outside, "inbox")));
    await assertFails(getDocs(collectionGroup(outside, "history")));
  }
  for (const inside of [authed(DEBO).firestore(), authed(HARI).firestore(), authed(FOUNDER).firestore()]) {
    await assertSucceeds(getDocs(collection(inside, "tasks")));
    await assertSucceeds(getDocs(collection(inside, "inbox")));
    await assertSucceeds(getDocs(collectionGroup(inside, "history")));
  }
  await assertSucceeds(getDoc(doc(db, "leads/SKY-PT-01")));
  await assertFails(getDoc(doc(db, "directives/d1")));
  await assertFails(getDoc(doc(db, "private/vault/leads/SKY-PT-01")));
  await assertFails(getDoc(doc(db, "config/roles")));
  await assertFails(setDoc(doc(db, "inbox/nope"), inbox({ raisedBy: "debo" })));
});

test("founder administers tasks and is the only writer for leads, directives, and private data", async () => {
  const db = authed(FOUNDER).firestore();
  await assertSucceeds(setDoc(doc(db, "tasks/t-founder"), task("t-founder", "mayank")));
  await assertSucceeds(setDoc(doc(db, "directives/d2"), {
    id: "d2",
    agentId: "hq-main",
    text: "Queue this",
    status: "queued",
    response: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  }));
  await assertSucceeds(getDoc(doc(db, "private/vault/leads/SKY-PT-01")));
  await assertFails(setDoc(doc(db, "leads/SKY-XX-02"), {
    code: "SKY-XX-02",
    brand: "skybox",
    stage: "new",
    temperature: "cold",
    country: "XX",
    lastContactAt: "2026-11-16",
    name: "Hidden",
    createdAt: STAMP,
    updatedAt: STAMP,
  }));
  await assertSucceeds(setDoc(doc(db, "tasks/t-founder/history/h2"), {
    personId: "founder",
    action: "created",
    summary: "Assigned",
    at: STAMP,
  }));
});

test("unverified founder cannot write", async () => {
  const db = authed(FOUNDER, false).firestore();
  await assertFails(updateDoc(doc(db, "tasks/t-debo"), { title: "Nope" }));
});

test("Hari Om can manage any task but not leads, directives, or private data", async () => {
  const db = authed(HARI).firestore();
  await assertSucceeds(setDoc(doc(db, "tasks/t-hari"), task("t-hari", "mayank")));
  await assertSucceeds(updateDoc(doc(db, "tasks/t-debo"), {
    ownerId: "intikhab",
    updatedAt: STAMP,
  }));
  await assertSucceeds(deleteDoc(doc(db, "tasks/t-shrishti")));
  await assertFails(getDoc(doc(db, "directives/d1")));
  await assertFails(getDoc(doc(db, "private/vault/leads/SKY-PT-01")));
  await assertFails(setDoc(doc(db, "leads/SKY-XX-03"), {
    code: "SKY-XX-03",
    brand: "skybox",
    stage: "new",
    temperature: "cold",
    country: "XX",
    lastContactAt: "2026-11-16",
    createdAt: STAMP,
    updatedAt: STAMP,
  }));
  await assertFails(updateDoc(doc(db, "config/roles"), { admins: [FOUNDER] }));
  await assertSucceeds(setDoc(doc(db, "tasks/t-debo/history/h3"), {
    personId: "hari-om",
    action: "reassigned",
    summary: "Reassigned to intikhab",
    at: STAMP,
  }));
});

test("a member can tick and comment on their own task only", async () => {
  const db = authed(DEBO).firestore();
  await assertSucceeds(updateDoc(doc(db, "tasks/t-debo"), {
    status: "done",
    closedAt: STAMP,
    updatedAt: STAMP,
  }));
  await assertSucceeds(updateDoc(doc(db, "tasks/t-debo"), {
    note: "Layouts are in",
    updatedAt: STAMP,
  }));
  await assertFails(updateDoc(doc(db, "tasks/t-debo"), { title: "Renamed" }));
  await assertFails(updateDoc(doc(db, "tasks/t-debo"), { ownerId: "mayank", updatedAt: STAMP }));
  await assertFails(updateDoc(doc(db, "tasks/t-shrishti"), { status: "done", updatedAt: STAMP }));
  await assertFails(deleteDoc(doc(db, "tasks/t-debo")));
  await assertFails(setDoc(doc(db, "tasks/t-free"), task("t-free", "debo")));
  await assertFails(updateDoc(doc(db, "tasks/t-debo"), {
    note: "write me at someone@example.com",
    updatedAt: STAMP,
  }));
});

test("an empty member mapping and an unknown account cannot write", async () => {
  const emptyDb = authed(EMPTY).firestore();
  await assertFails(updateDoc(doc(emptyDb, "tasks/t-debo"), { status: "done", updatedAt: STAMP }));
  await assertFails(getDoc(doc(emptyDb, "config/roles")));
  const guest = authed(GUEST).firestore();
  await assertFails(setDoc(doc(guest, "inbox/guest"), inbox({ raisedBy: "guest" })));
  await assertFails(getDoc(doc(guest, "config/roles")));
  const member = authed(DEBO).firestore();
  await assertSucceeds(getDoc(doc(member, "config/roles")));
});

test("members create main-bucket requests and update only status, response, and note", async () => {
  const db = authed(DEBO).firestore();
  await assertSucceeds(setDoc(doc(db, "inbox/made"), inbox({
    assignees: ["HQ", "pm-skybox"],
  })));
  await assertFails(setDoc(doc(db, "inbox/spoof"), inbox({ raisedBy: "shrishti" })));
  await assertSucceeds(updateDoc(doc(db, "inbox/in-hq"), {
    status: "picked_up",
    response: "HQ will route this",
    updatedAt: STAMP,
  }));
  await assertSucceeds(updateDoc(doc(db, "inbox/in-debo"), {
    status: "done",
    note: "Finished",
    updatedAt: STAMP,
  }));
  await assertFails(updateDoc(doc(db, "inbox/in-shri"), { status: "done", updatedAt: STAMP }));
  await assertFails(updateDoc(doc(db, "inbox/in-debo"), { title: "Changed title" }));
  await assertFails(updateDoc(doc(db, "inbox/in-debo"), { assignees: ["mayank"] }));
  await assertFails(deleteDoc(doc(db, "inbox/in-debo")));
  await assertFails(setDoc(doc(db, "inbox/mail"), inbox({ details: "ping a@b.co" })));
});

test("accepting saves the task and closes the request together", async () => {
  const accept = (db, taskId, ownerId, link = {}) => runTransaction(db, async (transaction) => {
    const request = doc(db, "inbox/in-debo");
    assert.equal((await transaction.get(request)).data().status, "new");
    transaction.set(doc(db, `tasks/${taskId}`), task(taskId, ownerId, { inboxId: "in-debo" }));
    transaction.update(request, { status: "picked_up", ...link, updatedAt: STAMP });
  });
  const db = authed(DEBO).firestore();
  await assertSucceeds(accept(db, "accepted", "debo"));
  await assert.rejects(accept(db, "accepted-again", "debo"));
  await env.withSecurityRulesDisabled((context) => updateDoc(doc(context.firestore(), "inbox/in-debo"), { status: "new" }));
  await assertSucceeds(accept(authed(FOUNDER).firestore(), "converted", "mayank", { taskId: "converted" }));
  await env.withSecurityRulesDisabled((context) => updateDoc(doc(context.firestore(), "inbox/in-debo"), { status: "new", taskId: null }));
  await assertSucceeds(accept(authed(HARI).firestore(), "by-admin", "mayank", { taskId: "by-admin" }));
});

test("a tagged member can accept a request into their own task", async () => {
  const db = authed(DEBO).firestore();
  await assertSucceeds(setDoc(doc(db, "tasks/from-inbox"), task("from-inbox", "debo", {
    inboxId: "in-debo",
    title: "Need a layout",
  })));
  await assertFails(setDoc(doc(db, "tasks/not-mine"), task("not-mine", "mayank", {
    inboxId: "in-debo",
  })));
  await assertSucceeds(setDoc(doc(db, "tasks/from-inbox/history/h-accept"), {
    personId: "debo",
    action: "accepted",
    summary: "Accepted from the main bucket",
    at: STAMP,
  }));
  await assertFails(setDoc(doc(db, "tasks/t-shrishti/history/nope"), {
    personId: "debo",
    action: "updated",
    summary: "Touched someone else",
    at: STAMP,
  }));
  await assertFails(setDoc(doc(db, "tasks/t-debo/history/mail"), {
    personId: "debo",
    action: "noted",
    summary: "email me",
    at: STAMP,
    email: DEBO,
  }));
});

test("admins can reassign, close, and delete main-bucket requests", async () => {
  const db = authed(HARI).firestore();
  await assertSucceeds(updateDoc(doc(db, "inbox/in-debo"), {
    assignees: ["mayank", "HQ"],
    status: "picked_up",
    updatedAt: STAMP,
  }));
  await assertSucceeds(deleteDoc(doc(db, "inbox/in-shri")));
  await assertSucceeds(setDoc(doc(db, "inbox/from-hari"), inbox({
    raisedBy: "hari-om",
    assignees: ["debo"],
  })));
});

test("team can read Kraya counts and only an admin can publish the public snapshot", async () => {
  const snapshot = {
    publishedAt: STAMP,
    open: 1,
    overdue: 0,
    shippedThisWeek: 0,
    brands: [],
    crew: [],
    today: { late: 0, due: 0, fresh: 0 },
    closedByDay: {},
    orbit: { agents: [], crew: [], unowned: 0 },
    pipeline: [{ brand: "Skybox", total: 2, syncedAt: "", stages: [{ name: "New Lead", count: 2 }] }],
  };
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "pipeline/skybox")));
  await assertFails(getDoc(doc(authed(GUEST).firestore(), "pipeline/skybox")));
  await assertSucceeds(getDoc(doc(authed(DEBO).firestore(), "pipeline/skybox")));
  await assertSucceeds(getDoc(doc(authed(HARI).firestore(), "pipeline/skybox")));
  await assertFails(setDoc(doc(authed(DEBO).firestore(), "pipeline/fnh"), { source: "kraya" }));
  await assertFails(setDoc(doc(authed(FOUNDER).firestore(), "pipeline/skybox"), { source: "kraya", total: 1 }));
  await assertSucceeds(setDoc(doc(authed(FOUNDER).firestore(), "public/snapshot"), snapshot));
  await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), "public/snapshot")));
  await assertFails(setDoc(doc(authed(DEBO).firestore(), "public/snapshot"), snapshot));
  await assertFails(setDoc(doc(authed(FOUNDER).firestore(), "public/snapshot"), { ...snapshot, email: FOUNDER }));
  await assertFails(setDoc(doc(authed(FOUNDER).firestore(), "public/snapshot"), { ...snapshot, tasks: [{ title: "Layout" }] }));
  const member = authed(DEBO).firestore();
  await assertSucceeds(updateDoc(doc(member, "tasks/t-debo"), {
    status: "open",
    lane: "doing",
    closedAt: null,
    updatedAt: STAMP,
  }));
  await assertFails(updateDoc(doc(member, "tasks/t-shrishti"), {
    status: "open",
    lane: "doing",
    closedAt: null,
    updatedAt: STAMP,
  }));
});

test("only an admin can close a task as no longer needed", async () => {
  const drop = { ...laneFields({ ownerId: "debo", startedAt: null }, "todo", STAMP), status: "done", lane: "done", closedAt: STAMP, dropped: true };
  await assertFails(updateDoc(doc(authed(DEBO).firestore(), "tasks/t-debo"), drop));
  await assertSucceeds(updateDoc(doc(authed(HARI).firestore(), "tasks/t-debo"), drop));
});

test("history is readable by the team and immutable", async () => {
  const db = authed(DEBO).firestore();
  await assertSucceeds(getDoc(doc(db, "tasks/t-debo/history/h1")));
  await assertFails(updateDoc(doc(db, "tasks/t-debo/history/h1"), { summary: "Changed" }));
});

function standup(id, extra = {}) {
  return {
    id,
    date: "2026-11-26",
    authorId: "shrishti",
    summary: "Ads went live. Woodman costing pending.",
    taskCount: 2,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

test("admins log standups; members read them; the public cannot", async () => {
  await assertSucceeds(setDoc(doc(authed(SHRISHTI).firestore(), "standups/s1"), standup("s1")));
  await assertSucceeds(setDoc(doc(authed(HARI).firestore(), "standups/s2"), standup("s2", { authorId: "hari-om" })));
  await assertSucceeds(setDoc(doc(authed(FOUNDER).firestore(), "standups/s3"), standup("s3", { authorId: "founder" })));
  await assertSucceeds(setDoc(doc(authed(SHRISHTI).firestore(), "tasks/t-from-standup"), task("t-from-standup", "gaurav")));
  await assertSucceeds(getDoc(doc(authed(DEBO).firestore(), "standups/s1")));
  await assertFails(setDoc(doc(authed(DEBO).firestore(), "standups/s4"), standup("s4", { authorId: "debo" })));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "standups/s1")));
  await assertFails(getDoc(doc(authed(GUEST).firestore(), "standups/s1")));
});

test("standup documents are shape-checked", async () => {
  const db = authed(SHRISHTI).firestore();
  await assertFails(setDoc(doc(db, "standups/s5"), standup("other-id")));
  await assertFails(setDoc(doc(db, "standups/s6"), standup("s6", { date: "26 Nov" })));
  await assertFails(setDoc(doc(db, "standups/s7"), standup("s7", { summary: "" })));
  await assertFails(setDoc(doc(db, "standups/s8"), standup("s8", { email: "x@y.z" })));
  await assertFails(setDoc(doc(db, "standups/s9"), standup("s9", { taskCount: 500 })));
});

function finishBatch(db, taskId, ownerId, fields = {}, link = {}) {
  const proofId = `proof-${taskId}`;
  const batch = writeBatch(db);
  batch.set(doc(db, "attachments", proofId), {
    id: proofId, parentType: "task", parentId: taskId, name: "Proof: Drive file",
    url: "https://drive.google.com/file/d/abc/view", addedBy: ownerId, addedAt: STAMP, ...link,
  });
  batch.update(doc(db, "tasks", taskId), {
    ...completionFields({ task: { ownerId, startedAt: null }, actorId: ownerId, agentIds: [], noOwnerIds: ["unassigned"], proofId, checker: "hari-om", now: STAMP }),
    ...fields,
  });
  return batch.commit();
}

test("a member closes their own task with proof, and can reopen it", async () => {
  const db = authed(DEBO).firestore();
  await assertSucceeds(finishBatch(db, "t-debo", "debo"));
  await assertSucceeds(updateDoc(doc(db, "tasks/t-debo"), laneFields({ ownerId: "debo", startedAt: null }, "doing", STAMP)));
  await assertFails(finishBatch(db, "t-shrishti", "shrishti"));
});

test("a member cannot approve their own proof or sign for someone else", async () => {
  const db = authed(DEBO).firestore();
  await assertFails(finishBatch(db, "t-debo", "debo", { proofCheck: "ok" }));
  await assertFails(finishBatch(db, "t-debo", "debo", { doneBy: "shrishti" }));
  await assertFails(finishBatch(db, "t-debo", "debo", { doneByKind: "agent" }));
  await assertFails(finishBatch(db, "t-debo", "debo", { proofId: "https://drive.google.com/x" }));
});

test("a member cannot swap the proof behind an approved check, but can still add a note", async () => {
  await assertSucceeds(finishBatch(authed(HARI).firestore(), "t-debo", "debo", { proofCheck: "ok" }));
  const db = authed(DEBO).firestore();
  await assertFails(updateDoc(doc(db, "tasks/t-debo"), { proofId: "other" }));
  await assertSucceeds(updateDoc(doc(db, "tasks/t-debo"), { note: "Sent to the client", updatedAt: STAMP }));
});

test("the HQ version before proof can still tick a task done", async () => {
  await assertSucceeds(updateDoc(doc(authed(DEBO).firestore(), "tasks/t-debo"), { status: "done", lane: "done", closedAt: STAMP, updatedAt: STAMP }));
});

test("proof links and folders are for the team only", async () => {
  await assertSucceeds(finishBatch(authed(DEBO).firestore(), "t-debo", "debo"));
  const folders = { folders: { fh: { debo: "https://drive.google.com/drive/folders/aaaaaaaaaaaa" } }, updatedAt: STAMP };
  await assertSucceeds(setDoc(doc(authed(HARI).firestore(), "config/proofFolders"), folders));
  await assertSucceeds(getDoc(doc(authed(DEBO).firestore(), "config/proofFolders")));
  await assertFails(setDoc(doc(authed(DEBO).firestore(), "config/proofFolders"), folders));
  await assertFails(setDoc(doc(authed(HARI).firestore(), "config/proofFolders"), { ...folders, extra: 1 }));
  for (const db of [env.unauthenticatedContext().firestore(), authed(GUEST).firestore()]) {
    await assertFails(getDoc(doc(db, "config/proofFolders")));
    await assertFails(getDoc(doc(db, "attachments/proof-t-debo")));
  }
});

async function seedActions() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await updateDoc(doc(db, "config/roles"), { approvers: { shrishti: ["skybox"], debo: ["company"] } });
    for (const kind of ACTION_KINDS) {
      for (const brand of ["skybox", null]) {
        const id = `${kind}-${brand ?? "none"}`;
        const { write } = recordReport({ id, actor: "hq-main", kind, summary: "Do it", brand, status: "proposed" }, null, { parked: true, routine: null, now: STAMP });
        await setDoc(doc(db, "actions", id), write);
      }
    }
    await setDoc(doc(db, "agents/hq-main"), { id: "hq-main", name: "HQ", group: "HQ", focus: "Runs HQ", mode: "active" });
    await setDoc(doc(db, "routines/r1"), { id: "r1", name: "Sync", agentId: "hq-main", version: "v2", kinds: ["write"] });
  });
}

const APPROVERS = [
  [FOUNDER, { role: "founder", id: "founder" }],
  [HARI, { role: "senior", id: "hari-om" }],
  [SHRISHTI, { role: "scoped", id: "shrishti", areas: ["skybox"] }],
  [DEBO, { role: "scoped", id: "debo", areas: ["company"] }],
];

for (const [email, who] of APPROVERS) {
  test(`${who.id} can decide exactly what canApprove says`, async () => {
    await seedActions();
    const db = authed(email).firestore();
    await Promise.all(
      ACTION_KINDS.flatMap((kind) =>
        ["skybox", null].map((brand) => {
          const write = updateDoc(doc(db, "actions", `${kind}-${brand ?? "none"}`), decisionFields(who, "approved", "", STAMP));
          return canApprove(who, { kind, brand }) ? assertSucceeds(write) : assertFails(write);
        }),
      ),
    );
  });
}

test("an approval is signed by the person giving it, and changes nothing else", async () => {
  await seedActions();
  const ref = doc(authed(HARI).firestore(), "actions/write-none");
  const ok = decisionFields({ role: "senior", id: "hari-om" }, "approved", "", STAMP);
  await assertFails(updateDoc(ref, { ...ok, approver: "founder" }));
  await assertFails(updateDoc(ref, { ...ok, approverKind: "claude" }));
  await assertFails(updateDoc(ref, { ...ok, summary: "Something else" }));
  await assertFails(updateDoc(ref, { ...ok, status: "done" }));
  await assertSucceeds(updateDoc(ref, { ...ok, status: "rejected", note: "Not now" }));
  await assertSucceeds(updateDoc(ref, ok));
  await assertFails(deleteDoc(ref));
  await assertFails(deleteDoc(doc(authed(FOUNDER).firestore(), "actions/write-none")));
});

test("the log is for approvers and admins, and private rows for the founder and Hari Om", async () => {
  await seedActions();
  const all = (db) => getDocs(collection(db, "actions"));
  const open = (db) => getDocs(query(collection(db, "actions"), where("private", "==", false)));
  await assertSucceeds(all(authed(FOUNDER).firestore()));
  await assertSucceeds(all(authed(HARI).firestore()));
  await assertFails(all(authed(SHRISHTI).firestore()));
  await assertSucceeds(open(authed(SHRISHTI).firestore()));
  await assertSucceeds(open(authed(DEBO).firestore()));
  for (const db of [authed(GUEST).firestore(), authed(EMPTY).firestore(), env.unauthenticatedContext().firestore()]) {
    await assertFails(open(db));
    await assertFails(getDoc(doc(db, "routines/r1")));
  }
});

test("only the founder writes to agents, and nobody signed in can log work as an agent", async () => {
  await seedActions();
  const message = {
    id: "m1", actor: "founder", kind: "instruction", summary: "Send the plan", detail: "", target: "hq-main", brand: null, status: "approved", private: true,
    routineId: null, alreadyDone: false, approver: "founder", approverKind: "human", decidedAt: STAMP, note: null, result: null, proofUrl: null, createdAt: STAMP, updatedAt: STAMP,
  };
  await assertSucceeds(setDoc(doc(authed(FOUNDER).firestore(), "actions/m1"), message));
  await assertFails(setDoc(doc(authed(HARI).firestore(), "actions/m2"), { ...message, id: "m2" }));
  await assertFails(setDoc(doc(authed(FOUNDER).firestore(), "actions/m3"), { ...message, id: "m3", private: false }));
  await assertFails(setDoc(doc(authed(FOUNDER).firestore(), "actions/m4"), { ...message, id: "m4", kind: "write" }));
});

test("a routine is approved at the version on file, by the founder or Hari Om", async () => {
  await seedActions();
  const approve = (id, version = "v2") => ({ approvedVersion: version, approvedBy: id, approvedAt: STAMP, active: true });
  await assertFails(updateDoc(doc(authed(SHRISHTI).firestore(), "routines/r1"), approve("shrishti")));
  await assertFails(updateDoc(doc(authed(HARI).firestore(), "routines/r1"), approve("hari-om", "v1")));
  await assertFails(updateDoc(doc(authed(HARI).firestore(), "routines/r1"), { ...approve("hari-om"), kinds: ["delete"] }));
  await assertSucceeds(updateDoc(doc(authed(HARI).firestore(), "routines/r1"), approve("hari-om")));
  await assertSucceeds(updateDoc(doc(authed(FOUNDER).firestore(), "routines/r1"), { ...approve("founder"), active: false }));
});

test("Hari Om can park an agent but not edit it; Shrishti can do neither", async () => {
  await seedActions();
  await assertSucceeds(updateDoc(doc(authed(HARI).firestore(), "agents/hq-main"), { mode: "parked" }));
  await assertFails(updateDoc(doc(authed(HARI).firestore(), "agents/hq-main"), { mode: "asleep" }));
  await assertFails(updateDoc(doc(authed(HARI).firestore(), "agents/hq-main"), { focus: "Other" }));
  await assertFails(updateDoc(doc(authed(SHRISHTI).firestore(), "agents/hq-main"), { mode: "active" }));
});

test("only the founder decides who else can approve", async () => {
  await assertSucceeds(updateDoc(doc(authed(FOUNDER).firestore(), "config/roles"), { approvers: { shrishti: ["skybox"] } }));
  await assertFails(updateDoc(doc(authed(HARI).firestore(), "config/roles"), { approvers: { "hari-om": ["fh"] } }));
});
