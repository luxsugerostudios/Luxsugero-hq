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
  if (!label || label === target.replace(/^https?:\/\//, "")) return target;
  return `${label} (${target})`;
}

/** Slack text to text HQ will accept: no markup, no emails and never an "@". */
export function cleanText(raw: string, people: People): string {
  return raw
    .replace(/<([^<>]*)>/g, (_, inner: string) => plain(inner, people))
    .replace(/https?:\/\/[^\s()]+/g, (url) => url.replaceAll("@", "%40"))
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "(email removed)")
    .replaceAll("@", "")
    // Last, so decoded text is never read as markup.
    .replace(/&(amp|lt|gt);/g, (_, name: string) => ENTITIES[name])
    .trim();
}

/** One Slack line to a task draft. A leading mention names the owner. */
export function draftFrom(raw: string, today: string, people: People): QuickDraft {
  const lead = /^\s*<@([A-Z0-9]+)(?:\|[^>]*)?>\s*[:,-]?\s*/.exec(raw);
  const mentioned = lead ? people[lead[1]] : undefined;
  const rest = lead && mentioned ? raw.slice(lead[0].length) : raw;
  const draft = parseQuickAdd(cleanText(rest, people), today, Object.values(people));
  // The second replace drops half an emoji left by the cut.
  const title = draft.title.slice(0, TITLE_LIMIT).replace(/[\uD800-\uDBFF]$/, "").trim();
  return { ...draft, title, ownerId: mentioned?.id ?? draft.ownerId };
}
