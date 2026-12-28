import type { Person, Task } from "./types.ts";

/**
 * People who have left. They cannot be given work, and any open task still in
 * their name shows as "No owner" so someone picks it up. Finished tasks and
 * history keep their name. Sign-in access is separate: remove their email from
 * `config/roles` in the Firebase console.
 */
export const LEAVERS: Record<string, string> = {
  debo: "Debo",
  siddhant: "Siddhant",
  megha: "Megha",
};

export function leaverName(id: string): string | undefined {
  return Object.hasOwn(LEAVERS, id) ? LEAVERS[id] : undefined;
}

export function withoutLeavers<T extends { people: Person[]; tasks: Task[] }>(data: T): T {
  return {
    ...data,
    people: data.people.filter((person) => !leaverName(person.id)),
    tasks: data.tasks.map((task) =>
      task.status === "open" && leaverName(task.ownerId) ? { ...task, ownerId: "unassigned" } : task,
    ),
  };
}
