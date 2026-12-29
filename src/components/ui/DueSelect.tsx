import { useState } from "react";
import { formatDay, kolkataDay } from "../../lib/dates";
import { NO_DATE, dueOptions, type DueChoice } from "../../lib/due";

const PICK = "pick";

/** One dropdown for a new task's due date. "No date" is there, but has to be chosen. */
export function DueSelect({ value, onChange, label = "Due date" }: { value: DueChoice; onChange: (value: DueChoice) => void; label?: string }) {
  const [picking, setPicking] = useState(false);
  const today = kolkataDay();
  const options = dueOptions(today);
  if (picking) {
    return (
      <input
        type="date"
        autoFocus
        aria-label={label}
        value={value === NO_DATE ? "" : value}
        min={today}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => setPicking(false)}
      />
    );
  }
  const other = value !== "" && value !== NO_DATE && !options.some((row) => row.value === value);
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => (event.target.value === PICK ? setPicking(true) : onChange(event.target.value))}
    >
      <option value="" disabled>Due when?</option>
      {options.map((row) => <option key={row.value} value={row.value}>{row.label}</option>)}
      {other ? <option value={value}>{formatDay(value)}</option> : null}
      <option value={PICK}>Pick a date…</option>
      <option value={NO_DATE}>No date</option>
    </select>
  );
}
