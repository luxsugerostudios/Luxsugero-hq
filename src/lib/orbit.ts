import type { Action } from "../../orchestrator/core/actions.mjs";
import type { Agent, BrandId, Task } from "./types.ts";

/** Owners that are buckets, not people. They never receive auto-balanced work. */
export const BUCKET_IDS = new Set(["unassigned", "everyone"]);

export const BRAND_COLOR: Record<BrandId, string> = {
  skybox: "#3de8ff",
  stays: "#ffb13b",
  fh: "#9b7bff",
  braj: "#ff4fa3",
};

export type LoadLevel = "room" | "steady" | "busy" | "overloaded";

export function loadLevel(count: number): LoadLevel {
  if (count === 0) return "room";
  if (count <= 2) return "steady";
  if (count <= 4) return "busy";
  return "overloaded";
}

export const LOAD_LABEL: Record<LoadLevel, string> = {
  room: "Has room",
  steady: "Steady",
  busy: "Busy",
  overloaded: "Overloaded",
};

export type AgentState = "working" | "waiting" | "queued" | "idle" | "sync" | "parked";

export const AGENT_STATE_LABEL: Record<AgentState, string> = {
  working: "Working",
  waiting: "Waiting for approval",
  queued: "Has work",
  idle: "Idle",
  sync: "Awaiting first sync",
  parked: "Parked",
};

/** Derive an agent's state only from what HQ actually stores. */
export function agentState(agent: Agent, actions: Action[], tasks: Task[]): AgentState {
  if (agent.mode === "parked") return "parked";
  const mine = actions.filter((item) => item.actor === agent.id || (item.kind === "instruction" && (item.target === agent.id || item.target === "all")));
  if (agent.waitingOnFounder.length > 0 || mine.some((item) => item.status === "proposed")) return "waiting";
  const open = tasks.filter((task) => task.ownerId === agent.id && task.status === "open");
  if (open.some((task) => task.lane === "doing")) return "working";
  if (open.length > 0 || mine.some((item) => item.status === "approved" || item.status === "answered")) return "queued";
  if (agent.focus.trim().toLowerCase() === "awaiting first sync") return "sync";
  return "idle";
}

/**
 * Human reporting line. Edit this when the org chart changes.
 * Agent lines in REPORTS_TO below are separate and can stay as they are.
 */
export type OrgSeat = {
  id: string;
  name: string;
  title: string;
  reportsTo: string | null;
};

export const ORG: OrgSeat[] = [
  { id: "abhay", name: "Abhay Bhati", title: "Director & Founder", reportsTo: null },
  { id: "hari-om", name: "Hari Om Mishra", title: "Operations & Automation Head · Project Head", reportsTo: "abhay" },
  { id: "shrishti", name: "Shrishti", title: "Marketing Head", reportsTo: "hari-om" },
  { id: "intikhab", name: "Intikhab", title: "Skybox Layouts, Sourcing & Invoicing", reportsTo: "hari-om" },
  { id: "gaurav", name: "Gaurav Choudhary", title: "International Logistics Head · F&H Sales", reportsTo: "hari-om" },
  { id: "mayank", name: "Mayank", title: "Marketing Intern", reportsTo: "shrishti" },
];

export function orgSeat(id: string): OrgSeat | undefined {
  return ORG.find((seat) => seat.id === id);
}

export function reportsToName(id: string | null): string {
  if (!id) return "";
  return orgSeat(id)?.name ?? "";
}

/** First word of a display name. Emails and extra tokens are dropped. */
export function firstName(name: string): string {
  const word = name.trim().split(/\s+/)[0] ?? "";
  if (!word || word.includes("@")) return "";
  return word.slice(0, 40);
}

/** Who each agent reports to: HQ, then brand PMs and departments, then day-to-day agents. */
export const REPORTS_TO: Record<string, string> = {
  "hq-main": "Founder",
  "pm-skybox": "hq-main",
  "pm-stays": "hq-main",
  "pm-fh": "hq-main",
  "pm-braj": "hq-main",
  "dept-sales-head": "hq-main",
  "dept-inbound": "dept-sales-head",
  "dept-outbound": "dept-sales-head",
  "dept-marketing": "hq-main",
  "dept-content": "dept-marketing",
  "dept-copy": "dept-content",
  "dept-ota": "pm-stays",
  "dept-collab": "dept-marketing",
  "dept-rd": "hq-main",
  "dept-architect": "dept-rd",
  "dept-legal": "hq-main",
  "dept-hr": "hq-main",
  "dept-advisor": "Founder",
  "dept-narada": "hq-main",
  "reel-scripts": "dept-content",
  "reel-prompts": "dept-content",
  "reel-media": "dept-content",
  "reel-video": "dept-content",
  "reel-audio": "dept-content",
  "reel-editor": "dept-content",
  "reel-qa": "dept-content",
  "agent-competition": "dept-marketing",
  "agent-freight": "dept-sales-head",
  "agent-optimizer": "hq-main",
  "agent-neosapien": "hq-main",
};

export type AgentLevel = "hq" | "pm" | "department" | "agent";

/** Agents HQ stores as a Department that do day-to-day work for another one. */
const DAY_TO_DAY = new Set(["dept-inbound", "dept-outbound", "dept-copy", "dept-ota", "dept-collab", "dept-architect"]);

export function agentLevel(agent: Pick<Agent, "id" | "group">): AgentLevel {
  if (agent.group === "HQ") return "hq";
  if (agent.group === "Brand PM") return "pm";
  return agent.group === "Agent" || DAY_TO_DAY.has(agent.id) ? "agent" : "department";
}

export type AgentBranch = { head: Agent; team: Agent[] };
export type AgentTree = { hq: AgentBranch[]; pms: AgentBranch[]; departments: AgentBranch[] };

/** HQ, then brand PMs, then departments, each with its day-to-day agents. Nobody is ever left out. */
export function agentTree(agents: Agent[]): AgentTree {
  const sorted = [...agents].sort((a, b) => a.order - b.order);
  const heads = sorted.filter((agent) => agentLevel(agent) !== "agent");
  const branches = new Map(heads.map((head) => [head.id, { head, team: [] as Agent[] }]));
  const loose: AgentBranch[] = [];
  for (const agent of sorted) {
    if (agentLevel(agent) !== "agent") continue;
    const parent = branches.get(REPORTS_TO[agent.id] ?? "hq-main");
    if (parent) parent.team.push(agent);
    else loose.push({ head: agent, team: [] });
  }
  const at = (level: AgentLevel) => [...branches.values()].filter((branch) => agentLevel(branch.head) === level);
  return { hq: at("hq"), pms: at("pm"), departments: [...at("department"), ...loose] };
}

export function brandOfAgent(agentId: string): BrandId | null {
  const match = /^pm-(skybox|stays|fh|braj)$/.exec(agentId);
  return match ? (match[1] as BrandId) : null;
}

export type Assignment = { taskId: string; personId: string };

/**
 * Hand each unowned task to whoever has the fewest open tasks at that moment.
 * Ties go to the earlier name in the roster order given.
 */
export function planBalance(
  unowned: Pick<Task, "id">[],
  load: { personId: string; count: number }[],
): Assignment[] {
  const pool = load
    .filter((row) => !BUCKET_IDS.has(row.personId))
    .map((row, index) => ({ ...row, index }));
  if (pool.length === 0) return [];
  return unowned.map((task) => {
    pool.sort((a, b) => a.count - b.count || a.index - b.index);
    pool[0].count += 1;
    return { taskId: task.id, personId: pool[0].personId };
  });
}
