import { daysOpen, isLate, type LateFields } from "../../lib/dates";

export function AgeBadge({ task, today }: { task: LateFields; today: string }) {
  const late = isLate(task, today);
  const days = daysOpen(task.givenDate, today);
  const tone = late ? "age-late" : days < 3 ? "age-fresh" : "age-mid";
  const label = `${late ? "Late, open" : "Open"} ${days} ${days === 1 ? "day" : "days"}`;
  return <span className={`age-badge ${tone}`} title={label}>{days}d</span>;
}
