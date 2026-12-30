import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from "firebase/auth";
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  FieldPath,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Firestore,
  type Query,
} from "firebase/firestore";
import { FOUNDER_EMAIL, isFirebaseConfigured } from "../firebaseConfig";
import { canApprove, canApproveRoutine, decisionFields, isDecidable, type Action, type Approver, type Routine } from "../../orchestrator/core/actions.mjs";
import { cleanFolderMap, completionFields, laneFields, type FolderMap } from "../../orchestrator/core/proof.ts";
import { getServices } from "./firebase";
import { kolkataDay } from "./dates";
import {
  loadSeed,
  mapAction,
  mapAgent,
  mapBrand,
  mapDirective,
  mapHistory,
  mapInbox,
  mapLead,
  mapPerson,
  mapPrivateLead,
  mapRoutine,
  mapStandup,
  mapAttachment,
  mapTask,
} from "./map";
import { withoutLeavers } from "./leavers";
import { splitDropped } from "./tasks";
import { directiveToAction } from "./messages";
import { BUCKET_IDS } from "./orbit";
import { mapPipeline } from "./pipeline";
import { checkerFor, personOf } from "./proof";
import { buildPublicSnapshot, snapshotContentKey } from "./publicSnapshot";
import type {
  Agent,
  DashboardData,
  InboxItem,
  Lane,
  Lead,
  PrivateLead,
  RolesDoc,
  Standup,
  Attachment,
  Task,
} from "./types";
import { EMPTY_DASHBOARD } from "./types";

export type Access = "signed-out" | "pending" | "guest" | "member" | "admin";

function readPreviewRole(): { access: "admin" | "member"; personId: string } | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null;
  const value = new URLSearchParams(window.location.search).get("as");
  if (value === "admin") return { access: "admin", personId: "founder" };
  if (value === "member") return { access: "member", personId: "hari-om" };
  return null;
}

export type Phase = "unconfigured" | "connecting" | "live" | "denied" | "unreachable";

const CONNECT_MS = 8000;

export type OpenLane = Exclude<Lane, "done">;
/** A new link, or a file already attached to the task. */
export type Proof = { name: string; url: string } | { attachmentId: string };

export type HqValue = {
  configured: boolean;
  phase: Phase;
  /** False until Firebase has said whether someone is signed in. */
  authReady: boolean;
  /** True once the team's tasks have loaded. */
  tasksReady: boolean;
  user: User | null;
  founderAccount: boolean;
  canEdit: boolean;
  isAdmin: boolean;
  isMember: boolean;
  access: Access;
  personId: string | null;
  viewOnly: boolean;
  data: DashboardData;
  actionError: string | null;
  clearActionError: () => void;
  signIn: () => Promise<void>;
  signOutUser: () => Promise<void>;
  saveTask: (task: Task, summary?: string) => Promise<void>;
  /** The only way to close a task: the proof and the finish are saved together. */
  completeTask: (task: Task, proof: Proof) => Promise<void>;
  /** Close a task nobody needs any more. It keeps its history and needs no proof. */
  dropTask: (task: Task) => Promise<void>;
  reopenTask: (task: Task) => Promise<void>;
  placeTask: (task: Task, lane: OpenLane) => Promise<void>;
  proofFolders: FolderMap;
  saveProofFolders: (folders: FolderMap) => Promise<void>;
  setTaskNote: (task: Task, note: string) => Promise<void>;
  reassignTask: (task: Task, ownerId: string) => Promise<void>;
  deleteTask: (id: string) => Promise<void>;
  createInbox: (item: InboxItem) => Promise<void>;
  updateInbox: (id: string, patch: Partial<Pick<InboxItem, "status" | "response" | "note" | "assignees" | "taskId" | "dueDate">>) => Promise<void>;
  acceptInbox: (item: InboxItem, dueDate: string | null) => Promise<void>;
  convertInbox: (item: InboxItem, ownerId: string, dueDate: string | null) => Promise<void>;
  saveLead: (lead: Lead, privateLead: PrivateLead | null) => Promise<void>;
  deleteLead: (code: string) => Promise<void>;
  /** What this person may approve, or null. */
  approver: Approver | null;
  /** "off" means firestore.rules with the activity log is not published yet. */
  logState: "loading" | "ready" | "off";
  decideAction: (action: Action, verdict: "approved" | "rejected", note?: string) => Promise<void>;
  setRoutineActive: (routine: Routine, active: boolean) => Promise<void>;
  /** The founder's answer or instruction to an agent, kept in the activity log. */
  saveMessage: (action: Action) => Promise<void>;
  /** Copy messages from before the activity log into it. */
  moveDirectives: () => Promise<void>;
  setAgentMode: (agent: Agent, mode: Agent["mode"]) => Promise<void>;
  addAgents: (agents: Agent[]) => Promise<void>;
  /** Person id to the areas they may approve for. Founder only. */
  approverAreas: Record<string, string[]>;
  approverCandidates: string[];
  setApproverAreas: (personId: string, areas: string[]) => Promise<void>;
  saveStandup: (standup: Standup) => Promise<void>;
  deleteStandup: (id: string) => Promise<void>;
  addAttachment: (item: Attachment) => Promise<void>;
  deleteAttachment: (id: string) => Promise<void>;
};

const HqContext = createContext<HqValue | null>(null);

export function useHqContext(): HqValue {
  const value = useContext(HqContext);
  if (!value) throw new Error("HQ context is missing");
  return value;
}

class RequestTaken extends Error {}

/** Saves the task and closes its request together, so a request accepted in Slack at the same moment makes only one task. */
async function saveRequestAsTask(db: Firestore, item: InboxItem, taskId: string, task: DocumentData, link: { taskId?: string }): Promise<void> {
  const request = doc(db, "inbox", item.id);
  await runTransaction(db, async (transaction) => {
    const current = (await transaction.get(request)).data();
    if (!current || current.taskId || current.status !== item.status) {
      throw new RequestTaken("This request was already accepted or changed.");
    }
    transaction.set(doc(db, "tasks", taskId), task);
    transaction.update(request, { status: "picked_up", ...link, updatedAt: task.updatedAt });
  });
}

function codeOf(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    return String((error as { code: string }).code);
  }
  return "";
}

function readable(error: unknown): string {
  const code = codeOf(error);
  if (code.includes("unauthorized-domain")) {
    return "This domain is not authorized for Google sign-in yet.";
  }
  if (code.includes("permission-denied")) {
    return "Firestore refused the write. Publish firestore.rules, then try again.";
  }
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: string }).message)
      .replace(/^Firebase:\s*/i, "")
      .slice(0, 280);
  }
  return "Something went wrong talking to Firebase.";
}

function mapped<T>(
  docs: Array<{ id: string; data: () => DocumentData }>,
  map: (id: string, raw: unknown) => T | null,
): T[] {
  const rows: T[] = [];
  for (const item of docs) {
    const row = map(item.id, item.data());
    if (row) rows.push(row);
  }
  return rows;
}

/** Clear the mark only when it is there, because a member may not touch the field. */
function undrop(task: Task): { dropped?: false } {
  return task.dropped ? { dropped: false } : {};
}

export function HqProvider({ children }: { children: ReactNode }) {
  const configured = isFirebaseConfigured();
  const services = configured ? getServices() : null;
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(!configured);
  const [tasksReady, setTasksReady] = useState(false);
  const [phase, setPhase] = useState<Phase>(configured ? "connecting" : "unconfigured");
  const [data, setData] = useState<DashboardData>(() => loadSeed());
  const [actionError, setActionError] = useState<string | null>(null);
  const [proofFolders, setProofFolders] = useState<FolderMap>({});
  const [rolesDoc, setRolesDoc] = useState<RolesDoc | null>(null);
  const [logState, setLogState] = useState<HqValue["logState"]>("loading");
  const [rolesState, setRolesState] = useState<"idle" | "loading" | "ready" | "denied">("idle");

  const founderAccount = Boolean(
    user?.email &&
      user.email.toLowerCase() === FOUNDER_EMAIL &&
      user.emailVerified,
  );
  const email = user?.email?.toLowerCase() ?? "";
  const mappedPerson =
    email && rolesDoc && typeof rolesDoc.members?.[email] === "string"
      ? rolesDoc.members[email]
      : "";
  const listedAdmin = Boolean(
    email && rolesDoc?.admins?.some((item) => item.toLowerCase() === email),
  );
  let access: Access = "signed-out";
  let personId: string | null = null;
  if (!user) {
    access = "signed-out";
  } else if (!user.emailVerified) {
    access = "guest";
  } else if (phase !== "live") {
    access = founderAccount ? "admin" : "pending";
    personId = founderAccount ? mappedPerson || "founder" : null;
  } else if (founderAccount || listedAdmin) {
    access = "admin";
    personId = mappedPerson || (founderAccount ? "founder" : "admin");
  } else if (mappedPerson) {
    access = "member";
    personId = mappedPerson;
  } else if (rolesState === "loading" || rolesState === "idle") {
    access = "pending";
  } else {
    access = "guest";
  }
  const preview = readPreviewRole();
  if (preview) {
    access = preview.access;
    personId = preview.personId;
  }
  const canEdit = founderAccount && phase === "live";
  const isAdmin = (access === "admin" && phase === "live") || preview?.access === "admin";
  const isMember = (access === "member" && phase === "live") || preview?.access === "member";
  const viewOnly = access === "guest";
  const areaKey = (rolesDoc?.approvers[mappedPerson] ?? []).join("|");
  const approver = useMemo<Approver | null>(() => {
    if (canEdit || preview?.access === "admin") return { role: "founder", id: "founder" };
    if (phase !== "live" || !mappedPerson) return null;
    if (listedAdmin && mappedPerson === "hari-om") return { role: "senior", id: mappedPerson };
    return areaKey ? { role: "scoped", id: mappedPerson, areas: areaKey.split("|") } : null;
  }, [canEdit, preview?.access, phase, mappedPerson, listedAdmin, areaKey]);

  useEffect(() => {
    if (!services) return;
    let active = true;
    void getRedirectResult(services.auth).catch((error: unknown) => {
      if (active) setActionError(readable(error));
    });
    const unsub = onAuthStateChanged(services.auth, (next) => {
      if (!active) return;
      setUser(next);
      setAuthReady(true);
    });
    return () => {
      active = false;
      unsub();
    };
  }, [services]);

  useEffect(() => {
    if (!services) return;
    const db = services.db;
    let failed = false;
    let settled = false;
    const seen = new Set<string>();
    const buffer: DashboardData = {
      ...EMPTY_DASHBOARD,
      people: [],
      agents: [],
      brands: [],
      leads: [],
    };

    // Called on every snapshot. The first complete set flips the phase to live;
    // every later snapshot must also reach the screen, or writes look like they
    // did nothing until a reload.
    const finish = () => {
      if (failed || seen.size < 4) return;
      const first = !settled;
      settled = true;
      setData((prev) => ({
        ...prev,
        people: withoutLeavers({ people: buffer.people, tasks: [] }).people,
        // Drop the bundled sample. The real tasks load once we know who is signed in.
        tasks: first && !preview ? [] : prev.tasks,
        agents: buffer.agents,
        brands: buffer.brands,
        leads: buffer.leads,
      }));
      if (first) setPhase("live");
    };

    const fail = (error: unknown) => {
      if (failed) return;
      failed = true;
      const denied = codeOf(error).includes("permission-denied");
      setPhase(denied ? "denied" : "unreachable");
      setData(loadSeed());
    };

    const listen = (
      name: "people" | "agents" | "brands" | "leads",
      apply: (docs: Array<{ id: string; data: () => DocumentData }>) => void,
    ) =>
      onSnapshot(
        collection(db, name),
        (snap) => {
          if (failed) return;
          apply(snap.docs);
          seen.add(name);
          finish();
        },
        (error) => fail(error),
      );

    const unsubs = [
      listen("people", (docs) => {
        buffer.people = mapped(docs, mapPerson);
      }),
      listen("agents", (docs) => {
        buffer.agents = mapped(docs, mapAgent);
      }),
      listen("brands", (docs) => {
        buffer.brands = mapped(docs, mapBrand);
      }),
      listen("leads", (docs) => {
        buffer.leads = mapped(docs, mapLead);
      }),
    ];

    const timer = window.setTimeout(() => {
      if (!settled && !failed) setPhase("unreachable");
    }, CONNECT_MS);

    return () => {
      window.clearTimeout(timer);
      for (const unsub of unsubs) unsub();
    };
  }, [services]);

  // Tasks, history and the main bucket are for the team only.
  const team = Boolean(user) && phase === "live" && (isAdmin || isMember);
  useEffect(() => {
    if (!services || !team) return;
    const unsub = onSnapshot(
      collection(services.db, "tasks"),
      (snap) => {
        const rows = withoutLeavers({ people: [], tasks: mapped(snap.docs, mapTask) }).tasks;
        setData((prev) => ({ ...prev, ...splitDropped(rows) }));
        setTasksReady(true);
      },
      (error) => setActionError(readable(error)),
    );
    return () => {
      unsub();
      setTasksReady(false);
      setData((prev) => ({ ...prev, tasks: [], dropped: [] }));
    };
  }, [services, team]);

  useEffect(() => {
    if (!services || !team) return;
    const db = services.db;
    const unsubInbox = onSnapshot(
      collection(db, "inbox"),
      (snap) => {
        setData((prev) => ({ ...prev, inbox: mapped(snap.docs, mapInbox) }));
      },
      () => {
        setData((prev) => ({ ...prev, inbox: [] }));
      },
    );
    const unsubHistory = onSnapshot(
      collectionGroup(db, "history"),
      (snap) => {
        const history: DashboardData["history"] = {};
        for (const item of snap.docs) {
          const taskId = item.ref.parent.parent?.id;
          if (!taskId) continue;
          const event = mapHistory(item.id, taskId, item.data());
          if (!event) continue;
          history[taskId] = [...(history[taskId] ?? []), event];
        }
        // Firestore returns events by random doc id; show them oldest first.
        for (const events of Object.values(history)) events.sort((a, b) => a.at.localeCompare(b.at));
        setData((prev) => ({ ...prev, history }));
      },
      () => {
        setData((prev) => ({ ...prev, history: {} }));
      },
    );
    return () => {
      unsubInbox();
      unsubHistory();
      setData((prev) => ({ ...prev, inbox: [], history: {} }));
    };
  }, [services, team]);

  // Attachments: links to Drive files on tasks and standups.
  useEffect(() => {
    if (!services || phase !== "live" || (!isAdmin && !isMember)) return;
    return onSnapshot(
      collection(services.db, "attachments"),
      (snap) => setData((prev) => ({ ...prev, attachments: mapped(snap.docs, mapAttachment).sort((a, b) => a.addedAt.localeCompare(b.addedAt)) })),
      () => setData((prev) => ({ ...prev, attachments: [] })),
    );
  }, [services, phase, isAdmin, isMember]);

  // Drive folders for proof. Team-only, so the links stay out of the public repo.
  useEffect(() => {
    if (!services || phase !== "live" || (!isAdmin && !isMember)) return;
    return onSnapshot(
      doc(services.db, "config", "proofFolders"),
      (snap) => setProofFolders(cleanFolderMap(snap.data()?.folders)),
      () => setProofFolders({}),
    );
  }, [services, phase, isAdmin, isMember]);

  // Standup log: team can read, admins write. Empty until the rule is published.
  useEffect(() => {
    if (!services || phase !== "live" || (!isAdmin && !isMember)) return;
    return onSnapshot(
      collection(services.db, "standups"),
      (snap) => {
        const standups = mapped(snap.docs, mapStandup).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
        setData((prev) => ({ ...prev, standups }));
      },
      () => setData((prev) => ({ ...prev, standups: [] })),
    );
  }, [services, phase, isAdmin, isMember]);

  useEffect(() => {
    if (!services || phase !== "live" || (!isAdmin && !isMember)) return;
    const db = services.db;
    const listen = (id: "skybox" | "fnh") =>
      onSnapshot(
        doc(db, "pipeline", id),
        (snap) => {
          const board = snap.exists() ? mapPipeline(id, snap.data()) : null;
          setData((prev) => {
            const rest = prev.pipelines.filter((item) => item.id !== id);
            return { ...prev, pipelines: board ? [...rest, board] : rest };
          });
        },
        () => {
          setData((prev) => ({ ...prev, pipelines: prev.pipelines.filter((item) => item.id !== id) }));
        },
      );
    const unsubs = [listen("skybox"), listen("fnh")];
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [services, phase, isAdmin, isMember]);

  // Activity log and routines. Finance, HR and founder messages stay with the
  // founder and the operations head, so everyone else asks for the open rows only.
  const seesAll = approver?.role === "founder" || approver?.role === "senior";
  const seesLog = isAdmin || Boolean(approver);
  useEffect(() => {
    if (!services || !user || phase !== "live" || !seesLog) return;
    const actions = collection(services.db, "actions");
    const parts = new Map<string, Action[]>();
    const listen = (key: string, source: Query) =>
      onSnapshot(
        source,
        (snap) => {
          parts.set(key, mapped(snap.docs, mapAction));
          const byId = new Map([...parts.values()].flat().map((item) => [item.id, item]));
          const rows = [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setData((prev) => ({ ...prev, actions: rows }));
          setLogState("ready");
        },
        () => {
          setLogState("off");
          setData((prev) => ({ ...prev, actions: [] }));
        },
      );
    const unsubs = seesAll
      ? [
          listen("waiting", query(actions, where("status", "==", "proposed"))),
          listen("recent", query(actions, orderBy("createdAt", "desc"), limit(500))),
        ]
      : [listen("open", query(actions, where("private", "==", false)))];
    unsubs.push(
      onSnapshot(
        collection(services.db, "routines"),
        (snap) => setData((prev) => ({ ...prev, routines: mapped(snap.docs, mapRoutine) })),
        () => setData((prev) => ({ ...prev, routines: [] })),
      ),
    );
    return () => {
      for (const unsub of unsubs) unsub();
      setData((prev) => ({ ...prev, actions: [], routines: [] }));
    };
  }, [services, user, phase, seesLog, seesAll]);

  const publishedKey = useRef("");
  useEffect(() => {
    // Without tasksReady this would publish zeros while the tasks are still loading.
    if (!services || phase !== "live" || !isAdmin || !tasksReady) return;
    const snapshot = buildPublicSnapshot({
      people: data.people,
      tasks: data.tasks,
      agents: data.agents,
      brands: data.brands,
      pipelines: data.pipelines,
    });
    const key = snapshotContentKey(snapshot);
    if (key === publishedKey.current) return;
    const handle = window.setTimeout(() => {
      publishedKey.current = key;
      void setDoc(doc(services.db, "public", "snapshot"), snapshot).catch((error: unknown) => {
        publishedKey.current = "";
        setActionError(readable(error));
      });
    }, 1200);
    return () => window.clearTimeout(handle);
  }, [services, phase, isAdmin, tasksReady, data.people, data.tasks, data.agents, data.brands, data.pipelines]);

  useEffect(() => {
    if (!services || !user || phase !== "live") {
      setRolesDoc(null);
      setRolesState(user && phase === "live" ? "loading" : "idle");
      return;
    }
    setRolesState("loading");
    return onSnapshot(
      doc(services.db, "config", "roles"),
      (snap) => {
        if (!snap.exists()) {
          setRolesDoc({ admins: [], members: {}, approvers: {} });
          setRolesState("ready");
          return;
        }
        const raw = snap.data() as { admins?: unknown; members?: unknown; approvers?: unknown };
        const admins = Array.isArray(raw.admins)
          ? raw.admins.filter((item): item is string => typeof item === "string")
          : [];
        const members: Record<string, string> = {};
        if (raw.members && typeof raw.members === "object") {
          for (const [key, value] of Object.entries(raw.members)) {
            members[key.toLowerCase()] = typeof value === "string" ? value : "";
          }
        }
        const approvers: Record<string, string[]> = {};
        if (raw.approvers && typeof raw.approvers === "object") {
          for (const [key, value] of Object.entries(raw.approvers)) {
            if (Array.isArray(value)) approvers[key] = value.filter((item): item is string => typeof item === "string");
          }
        }
        setRolesDoc({ admins, members, approvers });
        setRolesState("ready");
      },
      (error) => {
        setRolesDoc(null);
        setRolesState(codeOf(error).includes("permission-denied") ? "denied" : "ready");
      },
    );
  }, [services, user, phase]);

  useEffect(() => {
    if (!services || !canEdit) {
      setData((prev) =>
        prev.directives.length === 0 && Object.keys(prev.privateLeads).length === 0
          ? prev
          : { ...prev, directives: [], privateLeads: {} },
      );
      return;
    }
    const db = services.db;
    const unsubDirectives = onSnapshot(
      collection(db, "directives"),
      (snap) => {
        const directives = mapped(snap.docs, mapDirective);
        setData((prev) => ({ ...prev, directives }));
      },
      (error) => setActionError(readable(error)),
    );
    const unsubPrivate = onSnapshot(
      collection(db, "private", "vault", "leads"),
      (snap) => {
        const privateLeads: Record<string, PrivateLead> = {};
        for (const item of snap.docs) {
          const lead = mapPrivateLead(item.id, item.data());
          if (lead) privateLeads[lead.code] = lead;
        }
        setData((prev) => ({ ...prev, privateLeads }));
      },
      (error) => setActionError(readable(error)),
    );
    return () => {
      unsubDirectives();
      unsubPrivate();
    };
  }, [services, canEdit]);

  const api = useMemo<HqValue>(() => {
    async function requireDb() {
      if (!services || !canEdit) {
        const message = "Editing is limited to the signed-in founder.";
        setActionError(message);
        throw new Error(message);
      }
      return services.db;
    }

    async function save(write: Promise<void>) {
      await write.catch((error: unknown) => {
        setActionError(readable(error));
        throw error;
      });
    }

    function actorId() {
      return personId || (founderAccount ? "founder" : "admin");
    }

    async function writeHistory(taskId: string, action: string, summary: string) {
      if (!services || !personId) return;
      await setDoc(doc(services.db, "tasks", taskId, "history", crypto.randomUUID()), {
        personId: actorId(),
        action,
        summary,
        at: new Date().toISOString(),
      }).catch((error: unknown) => {
        setActionError(readable(error));
      });
    }

    function taskPayload(task: Task) {
      return {
        id: task.id,
        title: task.title,
        ownerId: task.ownerId,
        givenDate: task.givenDate,
        dueDate: task.dueDate,
        status: task.status,
        lane: task.lane,
        closedAt: task.closedAt,
        longTerm: task.longTerm,
        flagAfterDays: task.flagAfterDays,
        note: task.note,
        brand: task.brand,
        inboxId: task.inboxId,
        startedAt: task.startedAt,
        doneBy: task.doneBy,
        doneByKind: task.doneByKind,
        proofId: task.proofId,
        proofCheck: task.proofCheck,
        checker: task.checker,
        via: task.via,
        dropped: task.dropped === true,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      };
    }

    return {
      configured,
      phase,
      authReady,
      tasksReady,
      user,
      founderAccount,
      canEdit,
      isAdmin,
      isMember,
      access,
      personId,
      viewOnly,
      data,
      actionError,
      clearActionError: () => setActionError(null),
      async signIn() {
        if (!services) return;
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        try {
          await signInWithPopup(services.auth, provider);
        } catch (error) {
          const code = codeOf(error);
          if (code.includes("popup-blocked")) {
            await signInWithRedirect(services.auth, provider);
            return;
          }
          if (code.includes("popup-closed")) return;
          setActionError(readable(error));
        }
      },
      async signOutUser() {
        if (!services) return;
        await signOut(services.auth);
        setData((prev) => ({ ...prev, directives: [], privateLeads: {} }));
      },
      async saveTask(task, summary = "Updated the task") {
        if (!services || !isAdmin) {
          const message = "Only an admin can assign or edit a task.";
          setActionError(message);
          throw new Error(message);
        }
        const creating = !data.tasks.some((item) => item.id === task.id);
        await setDoc(doc(services.db, "tasks", task.id), taskPayload(task)).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
        await writeHistory(task.id, creating ? "created" : "updated", summary);
      },
      proofFolders,
      async saveProofFolders(folders) {
        if (!services || !isAdmin) {
          const message = "Only an admin can change the proof folders.";
          setActionError(message);
          throw new Error(message);
        }
        await setDoc(doc(services.db, "config", "proofFolders"), { folders, updatedAt: new Date().toISOString() }).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
      },
      async completeTask(task, proof) {
        const mine = Boolean(personId && task.ownerId === personId);
        if (!services || (!isAdmin && !(isMember && mine))) {
          const message = "You can only finish your own tasks.";
          setActionError(message);
          throw new Error(message);
        }
        const now = new Date().toISOString();
        const proofId = "attachmentId" in proof ? proof.attachmentId : crypto.randomUUID();
        const batch = writeBatch(services.db);
        if ("url" in proof) {
          batch.set(doc(services.db, "attachments", proofId), {
            id: proofId, parentType: "task", parentId: task.id, name: proof.name.slice(0, 120), url: proof.url, addedBy: actorId(), addedAt: now,
          });
        }
        const done = completionFields({
          task,
          actorId: personOf(actorId()),
          agentIds: data.agents.map((agent) => agent.id),
          noOwnerIds: [...BUCKET_IDS],
          proofId,
          checker: "",
          now,
        });
        batch.update(doc(services.db, "tasks", task.id), { ...done, ...undrop(task), checker: checkerFor(done.doneBy, data.history[task.id] ?? []) });
        await batch.commit().catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
        await writeHistory(task.id, "status", "Marked done with proof");
      },
      async dropTask(task) {
        if (!services || !isAdmin) {
          const message = "Only an admin can close a task as no longer needed.";
          setActionError(message);
          throw new Error(message);
        }
        const now = new Date().toISOString();
        await save(updateDoc(doc(services.db, "tasks", task.id), { ...laneFields(task, "todo", now), status: "done", lane: "done", closedAt: now, dropped: true }));
        await writeHistory(task.id, "dropped", "Closed as no longer needed");
      },
      async reopenTask(task) {
        const mine = Boolean(personId && task.ownerId === personId);
        if (!services || (!isAdmin && !(isMember && mine))) {
          const message = "You can only reopen your own tasks.";
          setActionError(message);
          throw new Error(message);
        }
        await updateDoc(doc(services.db, "tasks", task.id), { ...laneFields(task, "todo", new Date().toISOString()), ...undrop(task) }).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
        await writeHistory(task.id, "status", "Reopened");
      },
      async placeTask(task, lane) {
        const mine = Boolean(personId && task.ownerId === personId);
        if (!services || (!isAdmin && !(isMember && mine))) {
          const message = "You can only move your own tasks.";
          setActionError(message);
          throw new Error(message);
        }
        await updateDoc(doc(services.db, "tasks", task.id), { ...laneFields(task, lane, new Date().toISOString()), ...undrop(task) }).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
        const label = lane === "todo" ? "To do" : lane === "doing" ? "Doing" : "Waiting";
        await writeHistory(task.id, "status", `Moved to ${label}`);
      },
      async setTaskNote(task, note) {
        if (!services || (!isAdmin && !isMember)) {
          const message = "Sign in with a registered account to comment.";
          setActionError(message);
          throw new Error(message);
        }
        const updatedAt = new Date().toISOString();
        await updateDoc(doc(services.db, "tasks", task.id), { note, updatedAt }).catch(
          (error: unknown) => {
            setActionError(readable(error));
            throw error;
          },
        );
        await writeHistory(task.id, "noted", "Updated the note");
      },
      async reassignTask(task, ownerId) {
        if (!services || !isAdmin) {
          const message = "Only an admin can reassign a task.";
          setActionError(message);
          throw new Error(message);
        }
        const updatedAt = new Date().toISOString();
        await updateDoc(doc(services.db, "tasks", task.id), { ownerId, updatedAt }).catch(
          (error: unknown) => {
            setActionError(readable(error));
            throw error;
          },
        );
        await writeHistory(task.id, "reassigned", `Reassigned to ${ownerId}`);
      },
      async deleteTask(id) {
        if (!services || !isAdmin) {
          const message = "Only an admin can delete a task.";
          setActionError(message);
          throw new Error(message);
        }
        await writeHistory(id, "deleted", "Deleted the task");
        await deleteDoc(doc(services.db, "tasks", id)).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
      },
      async createInbox(item) {
        if (!services || (!isAdmin && !isMember) || !personId) {
          const message = "Sign in with a registered account to add a request.";
          setActionError(message);
          throw new Error(message);
        }
        await setDoc(doc(services.db, "inbox", item.id), {
          title: item.title,
          details: item.details,
          raisedBy: personId,
          assignees: item.assignees,
          dueDate: item.dueDate,
          brand: item.brand,
          status: "new",
          response: null,
          note: null,
          taskId: null,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        }).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
      },
      async updateInbox(id, patch) {
        if (!services || (!isAdmin && !isMember)) {
          const message = "Sign in with a registered account to update a request.";
          setActionError(message);
          throw new Error(message);
        }
        const next: Record<string, unknown> = { updatedAt: new Date().toISOString() };
        if (patch.status) next.status = patch.status;
        if ("response" in patch) next.response = patch.response;
        if ("note" in patch) next.note = patch.note;
        if (isAdmin && patch.assignees) next.assignees = patch.assignees;
        if (isAdmin && "taskId" in patch) next.taskId = patch.taskId;
        if (isAdmin && "dueDate" in patch) next.dueDate = patch.dueDate;
        await updateDoc(doc(services.db, "inbox", id), next).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
      },
      async acceptInbox(item, dueDate) {
        if (!services || !isMember || !personId) {
          const message = "Only a tagged member can accept a request.";
          setActionError(message);
          throw new Error(message);
        }
        if (item.status !== "new" || data.tasks.some((task) => task.inboxId === item.id)) {
          const message = "This request is already a task.";
          setActionError(message);
          throw new Error(message);
        }
        const now = new Date().toISOString();
        const taskId = crypto.randomUUID();
        const task: Task = {
          id: taskId,
          title: item.title,
          ownerId: personId,
          givenDate: kolkataDay(),
          dueDate,
          status: "open",
          lane: "todo",
          closedAt: null,
          longTerm: false,
          flagAfterDays: null,
          note: "",
          brand: item.brand,
          inboxId: item.id,
          startedAt: null,
          doneBy: null,
          doneByKind: null,
          proofId: null,
          proofCheck: null,
          checker: null,
          via: "hq",
          createdAt: now,
          updatedAt: now,
        };
        await saveRequestAsTask(services.db, item, taskId, taskPayload(task), {}).catch((error: unknown) => {
          setActionError(error instanceof RequestTaken ? error.message : readable(error));
          throw error;
        });
        await writeHistory(taskId, "accepted", "Accepted from the main bucket");
      },
      async convertInbox(item, ownerId, dueDate) {
        if (!services || !isAdmin) {
          const message = "Only an admin can convert a request into a task.";
          setActionError(message);
          throw new Error(message);
        }
        if (item.taskId || data.tasks.some((task) => task.inboxId === item.id)) {
          const message = "This request is already a task.";
          setActionError(message);
          throw new Error(message);
        }
        const now = new Date().toISOString();
        const taskId = crypto.randomUUID();
        const task: Task = {
          id: taskId,
          title: item.title,
          ownerId,
          givenDate: kolkataDay(),
          dueDate,
          status: "open",
          lane: "todo",
          closedAt: null,
          longTerm: false,
          flagAfterDays: null,
          note: "",
          brand: item.brand,
          inboxId: item.id,
          startedAt: null,
          doneBy: null,
          doneByKind: null,
          proofId: null,
          proofCheck: null,
          checker: null,
          via: "hq",
          createdAt: now,
          updatedAt: now,
        };
        await saveRequestAsTask(services.db, item, taskId, taskPayload(task), { taskId }).catch((error: unknown) => {
          setActionError(error instanceof RequestTaken ? error.message : readable(error));
          throw error;
        });
        await writeHistory(taskId, "created", `Converted from the main bucket for ${ownerId}`);
      },
      async saveLead(lead, privateLead) {
        const db = await requireDb();
        const batch = writeBatch(db);
        batch.set(doc(db, "leads", lead.code), {
          code: lead.code,
          brand: lead.brand,
          stage: lead.stage,
          temperature: lead.temperature,
          country: lead.country,
          lastContactAt: lead.lastContactAt,
          createdAt: lead.createdAt,
          updatedAt: lead.updatedAt,
        });
        if (privateLead) {
          batch.set(doc(db, "private", "vault", "leads", lead.code), {
            code: privateLead.code,
            name: privateLead.name,
            source: privateLead.source,
            note: privateLead.note,
            country: privateLead.country,
            email: privateLead.email,
            phone: privateLead.phone,
            updatedAt: lead.updatedAt,
          });
        }
        await batch.commit().catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
      },
      async deleteLead(code) {
        const db = await requireDb();
        const batch = writeBatch(db);
        batch.delete(doc(db, "leads", code));
        batch.delete(doc(db, "private", "vault", "leads", code));
        await batch.commit().catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
      },
      approver,
      logState,
      async decideAction(action, verdict, note = "") {
        if (!services || !approver || !canApprove(approver, action) || !isDecidable(action)) {
          const message = "You can't decide this one. It needs someone with the right approval.";
          setActionError(message);
          throw new Error(message);
        }
        await save(updateDoc(doc(services.db, "actions", action.id), decisionFields(approver, verdict, note, new Date().toISOString())));
      },
      async setRoutineActive(routine, active) {
        if (!services || !approver || !canApproveRoutine(approver)) {
          const message = "Only the founder or Hari Om can approve a routine.";
          setActionError(message);
          throw new Error(message);
        }
        await save(
          updateDoc(doc(services.db, "routines", routine.id), {
            active,
            approvedVersion: active ? routine.version : routine.approvedVersion,
            approvedBy: approver.id,
            approvedAt: new Date().toISOString(),
          }),
        );
      },
      async saveMessage(action) {
        const db = await requireDb();
        await save(setDoc(doc(db, "actions", action.id), { ...action }));
      },
      async moveDirectives() {
        const db = await requireDb();
        const known = new Set(data.actions.map((item) => item.id));
        const rows = data.directives.map(directiveToAction).filter((item) => !known.has(item.id));
        for (let index = 0; index < rows.length; index += 400) {
          const batch = writeBatch(db);
          for (const row of rows.slice(index, index + 400)) batch.set(doc(db, "actions", row.id), { ...row });
          await save(batch.commit());
        }
      },
      async setAgentMode(agent, mode) {
        if (!services || !approver || !canApproveRoutine(approver)) {
          const message = "Only the founder or Hari Om can park an agent.";
          setActionError(message);
          throw new Error(message);
        }
        await save(updateDoc(doc(services.db, "agents", agent.id), { mode }));
      },
      async addAgents(agents) {
        const db = await requireDb();
        const batch = writeBatch(db);
        for (const agent of agents) batch.set(doc(db, "agents", agent.id), { ...agent });
        await save(batch.commit());
      },
      approverAreas: rolesDoc?.approvers ?? {},
      approverCandidates: [...new Set(Object.values(rolesDoc?.members ?? {}))].filter((id) => id && id !== "hari-om" && id !== "founder" && id !== "abhay"),
      async setApproverAreas(id, areas) {
        const db = await requireDb();
        await save(updateDoc(doc(db, "config", "roles"), new FieldPath("approvers", id), areas));
      },
      async addAttachment(item) {
        if (!services || (!isAdmin && !isMember)) {
          const message = "Sign in with a team account to attach files.";
          setActionError(message);
          throw new Error(message);
        }
        await setDoc(doc(services.db, "attachments", item.id), { ...item }).catch((error: unknown) => {
          const message = codeOf(error).includes("permission")
            ? "Attachments are not switched on yet. Publish the latest firestore.rules in the Firebase console."
            : readable(error);
          setActionError(message);
          throw error;
        });
      },
      async deleteAttachment(id) {
        if (!services || !isAdmin) {
          const message = "Only an admin can remove an attachment.";
          setActionError(message);
          throw new Error(message);
        }
        await deleteDoc(doc(services.db, "attachments", id)).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
      },
      async deleteStandup(id) {
        if (!services || !isAdmin) {
          const message = "Only an admin can delete a standup.";
          setActionError(message);
          throw new Error(message);
        }
        await deleteDoc(doc(services.db, "standups", id)).catch((error: unknown) => {
          setActionError(readable(error));
          throw error;
        });
      },
      async saveStandup(standup) {
        if (!services || !isAdmin) {
          const message = "Only an admin can log a standup.";
          setActionError(message);
          throw new Error(message);
        }
        await setDoc(doc(services.db, "standups", standup.id), {
          id: standup.id,
          date: standup.date,
          authorId: standup.authorId,
          summary: standup.summary,
          taskCount: standup.taskCount,
          createdAt: standup.createdAt,
          updatedAt: standup.updatedAt,
        }).catch((error: unknown) => {
          const message = codeOf(error).includes("permission")
            ? "Standups are not switched on yet. Publish the latest firestore.rules in the Firebase console."
            : readable(error);
          setActionError(message);
          throw error;
        });
      },
    };
  }, [
    actionError,
    authReady,
    tasksReady,
    approver,
    logState,
    rolesDoc,
    canEdit,
    access,
    configured,
    data,
    founderAccount,
    isAdmin,
    isMember,
    personId,
    phase,
    proofFolders,
    services,
    user,
    viewOnly,
  ]);

  return <HqContext.Provider value={api}>{children}</HqContext.Provider>;
}
