import type { TaskVia } from "../../lib/types";

/** Marks tasks that were given in Slack. Tasks made in HQ need no label. */
export function ViaBadge({ via }: { via: TaskVia | null }) {
  return via === "slack" ? <span className="pill via-slack">Slack</span> : null;
}
