import { parseQuickAdd, type QuickDraft } from "../../src/lib/quickAdd.ts";

export type Linked = { id: string; name: string };
/** Slack user ID to the HQ person. */
export type People = Record<string, Linked>;

const TITLE_LIMIT = 180;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">" };

/** What one <...> piece of Slack markup should read as. */
function plain(inner: string, people: People): string {
  const bar = inner.indexOf("|");
  const target = bar < 0 ? inner : inner.slice(0, bar);
  const label = bar < 0 ? "" : inner.slice(bar + 1);
  if (target.startsWith("@")) return people[target.slice(1)]?.name ?? "someone";
  if (target.startsWith("#")) return label ? `#${label}` : "a channel";
  if (target.startsWith("!")) return label || target.slice(1).split("^")[0];
  if (target.startsWith("mailto:")) return "(email removed)";
  const bare = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!label || bare(label) === bare(target)) return target;
  return `${label} (${target})`;
}

/** HQ refuses an "@" anywhere. In a link it can be written another way. */
function withoutAt(text: string): string {
  return text
    .replace(/https?:\/\/[^\s()]+/g, (url) => url.replaceAll("@", "%40"))
    .replace(/[\p{L}\p{M}\p{N}_.%+-]+@[\p{L}\p{M}\p{N}_-]+(\.[\p{L}\p{M}\p{N}_-]+)+/gu, "(email removed)")
    .replaceAll("@", "");
}

/** Text typed into a form, or already saved in HQ. It holds no markup, so "<" and "&lt;" stay as they are. */
export function cleanTyped(raw: string): string {
  return withoutAt(raw).trim();
}

/** A Slack message to text HQ will accept: no markup, no emails and never an "@". */
export function cleanText(raw: string, people: People): string {
  return withoutAt(raw.replace(/<([^<>]*)>/g, (_, inner: string) => plain(inner, people)))
    // Last, so decoded text is never read as markup.
    .replace(/&(amp|lt|gt);/g, (_, name: string) => ENTITIES[name])
    .trim();
}

export function cutText(text: string, limit: number): string {
  // The replace drops half an emoji left by the cut.
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "").trim();
}

export const cutTitle = (title: string): string => cutText(title, TITLE_LIMIT);

/** Slack text to a task draft. A leading mention names the owner. */
export function draftFrom(raw: string, today: string, people: People): QuickDraft {
  const lead = /^\s*<@([A-Z0-9]+)(?:\|[^>]*)?>\s*[:,-]?\s*/.exec(raw);
  const mentioned = lead ? people[lead[1]] : undefined;
  const rest = lead && mentioned ? raw.slice(lead[0].length) : raw;
  const line = cleanText(rest, people).replace(/\s+/g, " ");
  const draft = parseQuickAdd(line, today, Object.values(people));
  return { ...draft, title: cutTitle(draft.title), ownerId: mentioned?.id ?? draft.ownerId };
}
