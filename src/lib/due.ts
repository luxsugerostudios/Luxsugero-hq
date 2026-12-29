import { addDays, formatDay } from "./dates.ts";

/** "" means nobody has chosen yet, "none" is a deliberate no date, anything else is a day. */
export type DueChoice = string;
export const NO_DATE = "none";

/** The task's due date for a choice that has been made. */
export function dueOf(choice: DueChoice): string | null {
  return choice === "" || choice === NO_DATE ? null : choice;
}

/** Today, tomorrow, this Friday, next Monday and a week from now, without repeats. */
export function dueOptions(today: string): { value: string; label: string }[] {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const next = (day: number) => addDays(today, (day - weekday + 7) % 7 || 7);
  const rows = [
    { value: today, label: "Today" },
    { value: addDays(today, 1), label: "Tomorrow" },
    { value: next(5), label: "Friday" },
    { value: next(1), label: "Monday" },
    { value: addDays(today, 7), label: "In a week" },
  ];
  return rows
    .filter((row, index) => rows.findIndex((other) => other.value === row.value) === index)
    .sort((a, b) => a.value.localeCompare(b.value))
    .map((row) => ({ value: row.value, label: `${row.label}, ${formatDay(row.value)}` }));
}
