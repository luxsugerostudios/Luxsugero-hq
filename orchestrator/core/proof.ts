/**
 * Proof-on-done rules. Pure functions with no HQ or Firebase imports, so this
 * folder can move to the shareable template later.
 */

export type DoerKind = "person" | "agent";
export type ProofCheck = "pending" | "ok" | "flagged";

/** The part of a task these rules read. */
export type ProofTask = { ownerId: string; startedAt: string | null };

export type CompletionFields = {
  status: "done";
  lane: "done";
  closedAt: string;
  updatedAt: string;
  doneBy: string;
  doneByKind: DoerKind;
  proofId: string;
  proofCheck: "pending";
  checker: string;
};

/** Brand (or "company") to person id to Drive folder link. "*" is the brand's own folder. */
export type FolderMap = Record<string, Record<string, string>>;

export const COMPANY = "company";
export const ANYONE = "*";

export function completionFields(input: {
  task: ProofTask;
  /** Who pressed the button. Used only when the task has no real owner. */
  actorId: string;
  agentIds: string[];
  noOwnerIds: string[];
  proofId: string;
  checker: string;
  now: string;
}): CompletionFields {
  const { task, actorId, agentIds, noOwnerIds, proofId, checker, now } = input;
  const doneBy = noOwnerIds.includes(task.ownerId) ? actorId : task.ownerId;
  return {
    status: "done",
    lane: "done",
    closedAt: now,
    updatedAt: now,
    doneBy,
    doneByKind: agentIds.includes(doneBy) ? "agent" : "person",
    proofId,
    proofCheck: "pending",
    checker,
  };
}

/** Moving to an open lane clears the finish, and stamps the first real start. */
export function laneFields(task: ProofTask, lane: "todo" | "doing" | "waiting", now: string) {
  return {
    status: "open" as const,
    lane,
    closedAt: null,
    updatedAt: now,
    startedAt: task.startedAt ?? (lane === "doing" ? now : null),
    doneBy: null,
    doneByKind: null,
    proofId: null,
    proofCheck: null,
    checker: null,
  };
}

/** The assigner checks a flagged proof, else the department head, else operations. Never the doer, unless nobody else is left. */
export function pickChecker(input: { doneBy: string; assignedBy: string | null; heads: string[]; fallback: string; last: string }): string {
  const { doneBy, assignedBy, heads, fallback, last } = input;
  const order = [assignedBy, ...heads, fallback, last];
  return order.find((id): id is string => Boolean(id) && id !== doneBy) ?? last;
}

const DRIVE_FOLDER = /^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]{10,}(?:[/?#]\S*)?$/;

export function isDriveFolder(url: string): boolean {
  return DRIVE_FOLDER.test(url);
}

/** The person's folder for the brand, else the brand's own folder, else the same two under company, else null. */
export function folderFor(map: FolderMap, brand: string | null, personId: string): string | null {
  const own = map[brand ?? COMPANY];
  const main = map[COMPANY];
  const order = [own?.[personId], own?.[ANYONE], main?.[personId], main?.[ANYONE]];
  return order.find((url): url is string => Boolean(url) && isDriveFolder(url!)) ?? null;
}

/** Read "brand/person link" lines. "brand/*" is the brand's own folder. */
export function parseFolderLines(text: string, brands: string[]): { map: FolderMap; errors: string[] } {
  const map: FolderMap = {};
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const match = /^([a-z]+)\/(\*|[a-z0-9][a-z0-9-]*)\s+(\S+)$/.exec(line);
    if (!match) {
      errors.push(`Line ${index + 1}: write it as brand/person, a space, then the folder link.`);
      return;
    }
    const [, brand, person, url] = match;
    if (brand !== COMPANY && !brands.includes(brand)) {
      errors.push(`Line ${index + 1}: "${brand}" is not a brand. Use ${[...brands, COMPANY].join(", ")}.`);
      return;
    }
    if (!isDriveFolder(url)) {
      errors.push(`Line ${index + 1}: that is not a Google Drive folder link.`);
      return;
    }
    (map[brand] ??= {})[person] = url;
  });
  return { map, errors };
}

export function formatFolderLines(map: FolderMap): string {
  return Object.keys(map)
    .sort()
    .flatMap((brand) => Object.keys(map[brand]).sort().map((person) => `${brand}/${person} ${map[brand][person]}`))
    .join("\n");
}

/** Keep only well-formed Drive folder links from a stored map. */
export function cleanFolderMap(raw: unknown): FolderMap {
  const map: FolderMap = {};
  if (!raw || typeof raw !== "object") return map;
  for (const [brand, people] of Object.entries(raw)) {
    if (!people || typeof people !== "object") continue;
    for (const [person, url] of Object.entries(people)) {
      if (typeof url === "string" && isDriveFolder(url)) (map[brand] ??= {})[person] = url;
    }
  }
  return map;
}
