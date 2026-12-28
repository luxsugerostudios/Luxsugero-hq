import { closedThisWeek, isOverdue, kolkataDay, stampToKolkataDay } from "./dates.ts";
import { ORG, agentState, firstName, formerName, orgSeat, REPORTS_TO, type AgentState } from "./orbit.ts";
import { buildHqNotes } from "./observations.ts";
import { KRAYA_BRANDS, KRAYA_LABEL } from "./pipeline.ts";
import { visibleTasks } from "./tasks.ts";
import type { Agent, Brand, Person, PipelineBoard, Task } from "./types.ts";

const EMAIL = /@/;
const MONEY = /[₹$€£]|\b(?:INR|USD|EUR|GBP|Rs\.?)\s?\d|\b\d[\d,]*\s*(?:lakh|crore)\b/i;

export type PublicTaskStatus = "open" | "overdue" | "done";
export type PublicOwnerKind = "person" | "ai" | "bucket";

export type PublicTask = {
  title: string;
  owner: string;
  status: PublicTaskStatus;
  /** Added later; older snapshots may not have these. */
  ownerKind?: PublicOwnerKind;
  given?: string;
  due?: string | null;
  /** Kolkata day the task was closed, for done tasks. */
  closed?: string;
  brand?: string | null;
};

export type PublicSnapshot = {
  publishedAt: string;
  open: number;
  overdue: number;
  shippedThisWeek: number;
  brands: { name: string; status: string }[];
  crew: { name: string; title: string; open: number }[];
  tasks: PublicTask[];
  orbit: {
    agents: { name: string; kind: "hq" | "brand" | "dept"; state: AgentState; reportsTo: string }[];
    crew: { name: string; title: string; open: number }[];
    unowned: number;
  };
  pipeline: { brand: string; total: number; syncedAt: string; stages: { name: string; count: number }[] }[];
  insights: { observations: string[]; recommendations: string[] };
};

function safeText(value: string, max = 180): string {
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed || trimmed.length > max || EMAIL.test(trimmed) || MONEY.test(trimmed)) return "";
  return trimmed;
}

function ownerLabel(ownerId: string, people: Person[], agents: Agent[] = []): { name: string; kind: PublicOwnerKind } {
  if (ownerId === "unassigned") return { name: "No owner", kind: "bucket" };
  if (ownerId === "everyone") return { name: "Everyone", kind: "bucket" };
  const seat = orgSeat(ownerId);
  if (seat) return { name: firstName(seat.name), kind: "person" };
  const person = people.find((item) => item.id === ownerId);
  if (person) return { name: firstName(person.name), kind: "person" };
  const former = formerName(ownerId);
  if (former) return { name: firstName(former), kind: "person" };
  const agent = agents.find((item) => item.id === ownerId);
  if (agent) return { name: safeText(agent.name, 80), kind: "ai" };
  return { name: "No owner", kind: "bucket" };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function taskStatus(task: Task, today: string): PublicTaskStatus {
  if (task.status === "done") return "done";
  return isOverdue(task.status, task.givenDate, today, task.flagAfterDays, task.longTerm) ? "overdue" : "open";
}

export function buildPublicSnapshot(input: {
  people: Person[];
  tasks: Task[];
  agents: Agent[];
  brands: Brand[];
  pipelines: PipelineBoard[];
  today?: string;
  publishedAt?: string;
}): PublicSnapshot {
  const today = input.today ?? kolkataDay();
  const tasks = visibleTasks(input.tasks);
  const openTasks = tasks.filter((task) => task.status === "open");
  const known = new Set(input.people.map((person) => person.id));
  const shown = tasks.filter(
    (task) => task.status === "open" || closedThisWeek(task.status, task.closedAt, today),
  );
  const publicTasks = shown.flatMap((task) => {
    const title = safeText(task.title);
    const owner = ownerLabel(task.ownerId, input.people, input.agents);
    if (!title || !owner.name) return [];
    const row: PublicTask = { title, owner: owner.name, ownerKind: owner.kind, status: taskStatus(task, today) };
    if (ISO_DAY.test(task.givenDate)) row.given = task.givenDate;
    row.due = task.dueDate && ISO_DAY.test(task.dueDate) ? task.dueDate : null;
    row.brand = task.brand ?? null;
    if (task.status === "done" && task.closedAt) {
      const day = stampToKolkataDay(task.closedAt);
      if (ISO_DAY.test(day)) row.closed = day;
    }
    return [row];
  });

  const openByOwner = new Map<string, number>();
  for (const task of openTasks) {
    openByOwner.set(task.ownerId, (openByOwner.get(task.ownerId) ?? 0) + 1);
  }
  const fromRoster = input.people
    .filter((person) => person.id !== "unassigned" && (Boolean(orgSeat(person.id)) || person.id === "everyone"))
    .map((person) => ({
      name: firstName(orgSeat(person.id)?.name ?? person.name),
      title: orgSeat(person.id)?.title ?? "",
      open: openByOwner.get(person.id) ?? 0,
    }));
  const extras = ORG.filter((seat) => !known.has(seat.id)).map((seat) => ({
    name: firstName(seat.name),
    title: seat.title,
    open: openByOwner.get(seat.id) ?? 0,
  }));
  const crew = [...extras, ...fromRoster].filter((row) => row.name);

  const agents = [...input.agents]
    .sort((a, b) => a.order - b.order)
    .flatMap((agent) => {
      const name = safeText(agent.name, 80);
      if (!name) return [];
      const parent = REPORTS_TO[agent.id];
      const parentAgent = parent ? input.agents.find((item) => item.id === parent) : undefined;
      const kind = agent.group === "HQ" ? "hq" : agent.group === "Brand PM" ? "brand" : "dept";
      const reportsTo = parentAgent ? safeText(parentAgent.name, 80) : parent && !parent.includes("@") ? parent : "";
      return [{ name, kind: kind as "hq" | "brand" | "dept", state: agentState(agent, []), reportsTo }];
    });

  const brands = [...input.brands]
    .sort((a, b) => a.order - b.order)
    .flatMap((brand) => {
      const name = safeText(brand.name, 80);
      return name ? [{ name, status: brand.status }] : [];
    });

  return {
    publishedAt: input.publishedAt ?? new Date().toISOString(),
    open: openTasks.length,
    overdue: openTasks.filter((task) => taskStatus(task, today) === "overdue").length,
    shippedThisWeek: tasks.filter((task) => closedThisWeek(task.status, task.closedAt, today)).length,
    brands,
    crew,
    tasks: publicTasks,
    orbit: {
      agents,
      crew,
      unowned: openTasks.filter(
        (task) =>
          task.ownerId === "unassigned" ||
          (!known.has(task.ownerId) && !orgSeat(task.ownerId) && !input.agents.some((agent) => agent.id === task.ownerId)),
      ).length,
    },
    pipeline: KRAYA_BRANDS.map((brand) => {
      const board = input.pipelines.find((item) => item.id === brand);
      return {
        brand: KRAYA_LABEL[brand],
        total: board?.total ?? 0,
        syncedAt: board?.syncedAt ?? "",
        stages: board?.stages ?? [],
      };
    }),
    insights: buildHqNotes({
      tasks,
      people: input.people,
      pipelines: input.pipelines,
      today,
      names: false,
    }),
  };
}

export function snapshotContentKey(snapshot: PublicSnapshot): string {
  const { publishedAt: _stamp, ...rest } = snapshot;
  return JSON.stringify(rest);
}

const FORMER_FIRST_NAMES = new Set(["Debo", "Megha", "Siddhant"]);

function presentCrew(rows: PublicSnapshot["crew"]): PublicSnapshot["crew"] {
  const titleByFirst = new Map(ORG.map((seat) => [firstName(seat.name), seat.title]));
  const activeFirst = new Set([...titleByFirst.keys(), "Everyone"]);
  return rows
    .filter((row) => activeFirst.has(row.name) && !FORMER_FIRST_NAMES.has(row.name))
    .map((row) => ({ ...row, title: titleByFirst.get(row.name) || row.title }));
}

/** Drop former crew from a published snapshot and fill current titles. */
export function presentPublicSnapshot(snapshot: PublicSnapshot): PublicSnapshot {
  const crew = presentCrew(snapshot.crew);
  return {
    ...snapshot,
    crew,
    orbit: { ...snapshot.orbit, crew: presentCrew(snapshot.orbit.crew) },
  };
}
