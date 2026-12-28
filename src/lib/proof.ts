import { pickChecker } from "../../orchestrator/core/proof.ts";
import { TEAM } from "./team.ts";
import type { TaskHistory } from "./types.ts";

const OPERATIONS = "hari-om";
const FOUNDER = "abhay";

/** History signs the founder's account as "founder"; the roster calls the same person "abhay". */
export function personOf(actorId: string): string {
  return actorId === "founder" ? FOUNDER : actorId;
}

/** Who looks at this proof if it gets flagged. */
export function checkerFor(doneBy: string, history: Pick<TaskHistory, "action" | "personId">[]): string {
  const created = history.find((event) => event.action === "created")?.personId;
  const assignedBy = created && created !== "admin" ? personOf(created) : null;
  const departments = TEAM.find((person) => person.id === doneBy)?.departments ?? [];
  const heads = TEAM.filter((person) => person.level === "head" && person.departments.some((item) => departments.includes(item))).map((person) => person.id);
  return pickChecker({ doneBy, assignedBy, heads, fallback: OPERATIONS, last: FOUNDER });
}
