import { closedThisWeek, diffDays, isOverdue, kolkataDay, stampToKolkataDay } from "./dates.ts";
import { ORG, agentState, firstName, orgSeat, REPORTS_TO, type AgentState } from "./orbit.ts";
import { withoutLeavers } from "./leavers.ts";
import { buildHqNotes } from "./observations.ts";
import { KRAYA_BRANDS, KRAYA_LABEL } from "./pipeline.ts";
import { splitDropped, visibleTasks } from "./tasks.ts";
import type { Agent, Brand, Person, PipelineBoard, Task } from "./types.ts";

const EMAIL = /@/;
const MONEY = /[₹$€£]|\b(?:INR|USD|EUR|GBP|Rs\.?)\s?\d|\b\d[\d,]*\s*(?:lakh|crore)\b/i;

/** Counts only. Task titles stay with the signed-in team. */
export type PublicCount = { name: string; open: number; late: number; done: number };

export type PublicSnapshot = {
  publishedAt: string;
  open: number;
  overdue: number;
  shippedThisWeek: number;
  brands: { name: string; status: string }[];
  crew: (PublicCount & { title: string })[];
  today: { late: number; due: number; fresh: number };
  /** Kolkata day to tasks closed that day, for the last seven days. */
  closedByDay: Record<string, number>;
  orbit: {
    agents: (PublicCount & { kind: "hq" | "brand" | "dept"; state: AgentState; reportsTo: string })[];
    crew: { name: string; title: string; open: number }[];
    unowned: number;
  };
  pipeline: { brand: string; total: number; syncedAt: string; stages: { name: string; count: number }[] }[];
  insights: { observations: string[]; recommendations: string[] };
};

/** Read a stored snapshot. One published before titles were removed has no counts per person. */
export function readPublicSnapshot(raw: PublicSnapshot): PublicSnapshot {
  const counted = <T extends { open?: number; late?: number; done?: number }>(row: T) => ({ ...row, open: row.open ?? 0, late: row.late ?? 0, done: row.done ?? 0 });
  return {
    ...raw,
    crew: raw.crew.map(counted),
    today: raw.today ?? { late: raw.overdue, due: 0, fresh: 0 },
    closedByDay: raw.closedByDay ?? {},
    orbit: { ...raw.orbit, agents: raw.orbit.agents.map(counted) },
  };
}

function safeText(value: string, max = 180): string {
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed || trimmed.length > max || EMAIL.test(trimmed) || MONEY.test(trimmed)) return "";
  return trimmed;
}

function isLate(task: Task, today: string): boolean {
  return isOverdue(task.status, task.givenDate, today, task.flagAfterDays, task.longTerm);
}

export function buildPublicSnapshot(raw: {
  people: Person[];
  tasks: Task[];
  agents: Agent[];
  brands: Brand[];
  pipelines: PipelineBoard[];
  today?: string;
  publishedAt?: string;
}): PublicSnapshot {
  const input = withoutLeavers(raw);
  const today = input.today ?? kolkataDay();
  const tasks = visibleTasks(splitDropped(input.tasks).tasks);
  const openTasks = tasks.filter((task) => task.status === "open");
  const known = new Set(input.people.map((person) => person.id));
  const countFor = (ownerId: string) => {
    const mine = tasks.filter((task) => task.ownerId === ownerId);
    return {
      open: mine.filter((task) => task.status === "open").length,
      late: mine.filter((task) => isLate(task, today)).length,
      done: mine.filter((task) => closedThisWeek(task.status, task.closedAt, today)).length,
    };
  };
  const closedByDay: Record<string, number> = {};
  for (const task of tasks) {
    const day = task.status === "done" && task.closedAt ? stampToKolkataDay(task.closedAt) : "";
    const ago = day ? diffDays(day, today) : -1;
    if (ago >= 0 && ago < 7) closedByDay[day] = (closedByDay[day] ?? 0) + 1;
  }
  const late = openTasks.filter((task) => isLate(task, today) || Boolean(task.dueDate && task.dueDate < today));
  const onTime = openTasks.filter((task) => !late.includes(task));

  const fromRoster = input.people
    .filter((person) => person.id !== "unassigned")
    .map((person) => ({
      name: firstName(orgSeat(person.id)?.name ?? person.name),
      title: orgSeat(person.id)?.title ?? "",
      ...countFor(person.id),
    }));
  const extras = ORG.filter((seat) => !known.has(seat.id)).map((seat) => ({
    name: firstName(seat.name),
    title: seat.title,
    ...countFor(seat.id),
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
      return [{ name, ...countFor(agent.id), kind: kind as "hq" | "brand" | "dept", state: agentState({ ...agent, mode: "active" }, [], []), reportsTo }];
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
    overdue: openTasks.filter((task) => isLate(task, today)).length,
    shippedThisWeek: tasks.filter((task) => closedThisWeek(task.status, task.closedAt, today)).length,
    brands,
    crew,
    today: {
      late: late.length,
      due: onTime.filter((task) => task.dueDate === today).length,
      fresh: onTime.filter((task) => task.dueDate !== today && task.givenDate === today).length,
    },
    closedByDay,
    orbit: {
      agents,
      crew: crew.map(({ name, title, open }) => ({ name, title, open })),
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
