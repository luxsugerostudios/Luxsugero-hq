import { useHqContext } from "../../lib/hq";
import { leaverName } from "../../lib/leavers";
import { agentLevel, orgSeat, type AgentLevel } from "../../lib/orbit";

export type OwnerGroup = { label: string; options: { id: string; label: string }[] };

/** People first (with Everyone), then agents in the order of the agent tree. */
export function useOwnerGroups(): OwnerGroup[] {
  const { data } = useHqContext();
  const level = (...levels: AgentLevel[]) =>
    [...data.agents]
      .filter((agent) => levels.includes(agentLevel(agent)))
      .sort((a, b) => a.order - b.order)
      .map((agent) => ({ id: agent.id, label: agent.mode === "parked" ? `${agent.name} (parked)` : agent.name }));
  return [
    {
      label: "People",
      options: [...data.people]
        .filter((person) => person.id !== "unassigned")
        .sort((a, b) => (a.id === "everyone" ? 1 : 0) - (b.id === "everyone" ? 1 : 0) || a.order - b.order)
        .map((person) => ({ id: person.id, label: orgSeat(person.id)?.name ?? person.name })),
    },
    { label: "Brand PMs", options: level("pm") },
    { label: "HQ and departments", options: level("hq", "department") },
    { label: "Day-to-day agents", options: level("agent") },
  ].filter((group) => group.options.length > 0);
}

export function ownerLabel(id: string, groups: OwnerGroup[]): string {
  if (id === "unassigned") return "No owner";
  for (const group of groups) {
    const hit = group.options.find((option) => option.id === id);
    if (hit) return hit.label;
  }
  return leaverName(id) ?? id;
}

/** One dropdown for picking a task owner. `allowNone` adds a "No owner" choice. */
export function OwnerSelect({
  value,
  onChange,
  label = "Owner",
  allowNone = false,
  disabled = false,
  className,
}: {
  value: string;
  onChange: (id: string) => void;
  label?: string;
  allowNone?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const groups = useOwnerGroups();
  const known = value === "unassigned" || groups.some((group) => group.options.some((option) => option.id === value));
  return (
    <select
      aria-label={label}
      className={className}
      value={known ? value : ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {allowNone || value === "unassigned" ? <option value="unassigned">No owner</option> : null}
      {!known ? <option value="" disabled>{leaverName(value) ? `${leaverName(value)} (left)` : "Pick an owner"}</option> : null}
      {groups.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.options.map((option) => (
            <option key={option.id} value={option.id}>{option.label}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
