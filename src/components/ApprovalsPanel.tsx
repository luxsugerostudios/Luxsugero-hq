import { useState } from "react";
import { COMPANY_AREA, canApprove, canApproveRoutine, isDecidable, isRoutineApproved, type Action, type Routine } from "../../orchestrator/core/actions.mjs";
import { formatStamp, kolkataDay, stampToKolkataDay, weekBounds } from "../lib/dates";
import { useHqContext } from "../lib/hq";
import { ACTION_KIND_LABEL, ACTION_STATUS_LABEL } from "../lib/labels";
import { firstName, orgSeat } from "../lib/orbit";
import { BRAND_IDS } from "../lib/types";
import { actorName } from "./TasksPanel";

const HISTORY_STEP = 50;

function useNames() {
  const { data } = useHqContext();
  return {
    agent: (id: string) => data.agents.find((item) => item.id === id)?.name ?? actorName(id, data.people),
    brand: (id: string | null) => (id ? (data.brands.find((item) => item.id === id)?.name ?? id) : null),
    person: (id: string) => (id === "founder" ? "the founder" : id === "claude" ? "Claude" : firstName(orgSeat(id)?.name ?? actorName(id, data.people))),
  };
}

export function ApprovalsPanel() {
  const hq = useHqContext();
  const names = useNames();
  const [brand, setBrand] = useState("all");
  const [agentId, setAgentId] = useState("all");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(HISTORY_STEP);
  const { actions, routines } = hq.data;

  if (!hq.isAdmin && !hq.approver) return <p className="empty">Approvals are for people who can approve work. Ask the founder for access.</p>;

  const actors = [...new Set(actions.map((item) => item.actor))].sort((a, b) => names.agent(a).localeCompare(names.agent(b)));
  const match = (item: Action) =>
    (brand === "all" || (item.brand ?? COMPANY_AREA) === brand) && (agentId === "all" || item.actor === agentId);
  const waiting = actions.filter((item) => item.status === "proposed");
  const queue = waiting
    .filter(match)
    .sort((a, b) => Number(b.alreadyDone) - Number(a.alreadyDone) || a.createdAt.localeCompare(b.createdAt));
  const needle = search.trim().toLowerCase();
  const history = actions.filter(
    (item) =>
      item.status !== "proposed" &&
      match(item) &&
      (!needle || [item.summary, item.detail, item.target, item.result, item.note, names.agent(item.actor)].some((text) => text?.toLowerCase().includes(needle))),
  );
  const newRoutines = routines.filter((item) => item.approvedVersion !== item.version);
  const otherRoutines = routines.filter((item) => !newRoutines.includes(item));

  const { start, end } = weekBounds(kolkataDay());
  const thisWeek = (stamp: string | null) => {
    const day = stamp ? stampToKolkataDay(stamp) : "";
    return Boolean(day && day >= start && day <= end);
  };
  const closed = hq.data.tasks.filter((task) => task.status === "done" && thisWeek(task.closedAt));
  const decided = actions.filter((item) => item.approverKind !== "routine" && thisWeek(item.decidedAt)).length;
  const unapproved = actions.filter((item) => item.alreadyDone && thisWeek(item.createdAt)).length;

  return (
    <section aria-labelledby="approvals-heading" className="approvals">
      <div className="section-head big-head">
        <h2 id="approvals-heading">Approvals</h2>
        <p className="meta">What agents want to do, and a record of what they did.</p>
      </div>
      <p className="meta">This week: {closed.filter((task) => task.proofId).length} of {closed.length} finished tasks have proof, {decided} {decided === 1 ? "request" : "requests"} decided, {unapproved} done without approval.</p>
      {hq.logState === "off" ? (
        <p className="banner error" role="alert">The activity log is not switched on yet. Publish the latest firestore.rules in the Firebase console, then reload.</p>
      ) : null}

      <div className="filters">
        <select aria-label="Brand" value={brand} onChange={(event) => setBrand(event.target.value)}>
          <option value="all">All brands</option>
          {BRAND_IDS.map((id) => <option key={id} value={id}>{names.brand(id)}</option>)}
          <option value={COMPANY_AREA}>Company</option>
        </select>
        <select aria-label="Agent" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
          <option value="all">All agents</option>
          {actors.map((id) => <option key={id} value={id}>{names.agent(id)}</option>)}
        </select>
      </div>

      <h3>Waiting ({queue.length})</h3>
      {queue.length ? (
        <div className="stack">{queue.map((item) => <ActionCard key={item.id} action={item} />)}</div>
      ) : (
        <p className="empty">{waiting.length ? "Nothing waiting matches these filters." : "Nothing is waiting for approval."}</p>
      )}

      {newRoutines.length ? (
        <>
          <h3>New or changed routines ({newRoutines.length})</h3>
          <p className="meta">Approve a routine once and its work runs without asking. If its instructions change, it comes back here.</p>
          <div className="stack">{newRoutines.map((item) => <RoutineCard key={item.id} routine={item} />)}</div>
        </>
      ) : null}

      <h3>History</h3>
      <input type="search" className="log-search" aria-label="Search history" placeholder="Search history" value={search} onChange={(event) => setSearch(event.target.value)} />
      {history.length ? (
        <ul className="log">
          {history.slice(0, shown).map((item) => <LogRow key={item.id} action={item} />)}
        </ul>
      ) : <p className="empty">{needle ? "No matches." : "Nothing logged yet."}</p>}
      {history.length > shown ? <button type="button" className="ghost" onClick={() => setShown(shown + HISTORY_STEP)}>Show more</button> : null}

      {otherRoutines.length ? (
        <details className="approve-more">
          <summary>Reviewed routines ({otherRoutines.length})</summary>
          <div className="stack">{otherRoutines.map((item) => <RoutineCard key={item.id} routine={item} />)}</div>
        </details>
      ) : null}
      {hq.canEdit ? <WhoCanApprove /> : null}
    </section>
  );
}

/** Shown once something has waited more than a day. */
function Waiting({ since }: { since: string }) {
  const days = Math.floor((Date.now() - Date.parse(since)) / 86_400_000);
  return days >= 1 ? <p className="ask-flag is-wait">Waiting {days} {days === 1 ? "day" : "days"}</p> : null;
}

/** One waiting request. Approve is one click; Reject opens a note, then one more. */
export function ActionCard({ action }: { action: Action }) {
  const hq = useHqContext();
  const names = useNames();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const allowed = canApprove(hq.approver, action) && isDecidable(action);
  const decide = (verdict: "approved" | "rejected") => {
    setBusy(true);
    void hq.decideAction(action, verdict, note).catch(() => undefined).finally(() => setBusy(false));
  };
  const where = [names.agent(action.actor), action.target, names.brand(action.brand)].filter(Boolean).join(" · ");
  return (
    <article className={action.alreadyDone ? "ask is-late" : "ask"}>
      {action.alreadyDone ? <p className="ask-flag">Done without approval</p> : null}
      {action.status === "proposed" ? <Waiting since={action.createdAt} /> : null}
      <h4>{action.summary}</h4>
      <p className="meta">{ACTION_KIND_LABEL[action.kind]} · {where} · {formatStamp(action.createdAt)}</p>
      {action.detail ? <p className="ask-detail">{action.detail}</p> : null}
      {action.result ? <p className="ask-detail">Result: {action.result}</p> : null}
      {action.proofUrl ? <p><a href={action.proofUrl} target="_blank" rel="noreferrer">Open the proof</a></p> : null}
      {!allowed ? <p className="meta">{action.kind === "finance" ? "Only the founder can decide this." : "Someone else has to decide this."}</p> : null}
      {allowed && !rejecting ? (
        <div className="row">
          <button type="button" className="primary" disabled={busy} onClick={() => decide("approved")}>{action.alreadyDone ? "Accept" : "Approve"}</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => setRejecting(true)}>Reject</button>
        </div>
      ) : null}
      {allowed && rejecting ? (
        <form className="wf-reply" onSubmit={(event) => { event.preventDefault(); decide("rejected"); }}>
          <textarea autoFocus rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} aria-label="Why, or what to change (optional)" placeholder="Why, or what to change (optional)" />
          <div className="row">
            <button type="submit" className="primary" disabled={busy}>Reject</button>
            <button type="button" className="ghost" onClick={() => setRejecting(false)}>Cancel</button>
          </div>
        </form>
      ) : null}
    </article>
  );
}

function LogRow({ action }: { action: Action }) {
  const hq = useHqContext();
  const names = useNames();
  const flip = action.status === "approved" ? "rejected" : "approved";
  const canFlip = (action.status === "approved" || action.status === "rejected") && canApprove(hq.approver, action) && action.kind !== "question" && action.kind !== "instruction";
  const by = action.approver
    ? action.approverKind === "routine" ? "under an approved routine" : `by ${names.person(action.approver)}`
    : "";
  const status = action.alreadyDone && action.status === "approved" ? "Accepted after it was done" : ACTION_STATUS_LABEL[action.status];
  return (
    <li className={`log-row is-${action.status}`}>
      <div>
        <p>{action.summary}</p>
        <p className="meta">{names.agent(action.actor)} · {ACTION_KIND_LABEL[action.kind]}{action.target ? ` · ${names.agent(action.target)}` : ""} · {formatStamp(action.createdAt)}</p>
        {action.note ? <p className="meta">Note: {action.note}</p> : null}
        {action.result ? <p className="meta">Result: {action.result}</p> : null}
      </div>
      <div className="log-side">
        <span><b>{status}</b> {by}</span>
        {action.proofUrl ? <a href={action.proofUrl} target="_blank" rel="noreferrer">Proof</a> : null}
        {canFlip ? (
          <button type="button" className="wf-link" onClick={() => void hq.decideAction(action, flip, action.note ?? "").catch(() => undefined)}>
            {flip === "approved" ? "Approve instead" : "Take back"}
          </button>
        ) : null}
      </div>
    </li>
  );
}

function RoutineCard({ routine }: { routine: Routine }) {
  const hq = useHqContext();
  const names = useNames();
  const [busy, setBusy] = useState(false);
  const approved = isRoutineApproved(routine);
  const newVersion = routine.approvedVersion !== routine.version;
  const changed = Boolean(routine.approvedVersion) && routine.approvedVersion !== routine.version;
  const set = (active: boolean) => {
    setBusy(true);
    void hq.setRoutineActive(routine, active).catch(() => undefined).finally(() => setBusy(false));
  };
  return (
    <article className="ask">
      <h4>{routine.name}</h4>
      <p className="meta">
        {names.agent(routine.agentId)} · {routine.trigger} · {routine.kinds.map((kind) => ACTION_KIND_LABEL[kind]).join(", ")}
      </p>
      <p className="meta">
        {changed ? "Changed since it was approved" : approved ? `Approved by ${names.person(routine.approvedBy ?? "founder")}` : routine.approvedVersion || routine.approvedBy ? "Off" : "Never approved"}
      </p>
      {newVersion && routine.updatedAt ? <Waiting since={routine.updatedAt} /> : null}
      <details>
        <summary>Read its instructions</summary>
        <p className="ask-detail">{routine.instructions}</p>
      </details>
      {canApproveRoutine(hq.approver) ? (
        <div className="row">
          {approved
            ? <button type="button" className="ghost" disabled={busy} onClick={() => set(false)}>Turn off</button>
            : <button type="button" className="primary" disabled={busy} onClick={() => set(true)}>Approve routine</button>}
        </div>
      ) : null}
    </article>
  );
}

/** Founder only: let someone approve everyday work for the brands they look after. */
function WhoCanApprove() {
  const hq = useHqContext();
  const names = useNames();
  const areas = [...BRAND_IDS, COMPANY_AREA];
  return (
    <details className="approve-more">
      <summary>Who can approve</summary>
      <p className="meta">You approve everything. Hari Om approves everything except finance. Pick brands below to let others approve everyday work and email drafts for those brands. They can never approve finance, HR, announcements or deletes.</p>
      {hq.approverCandidates.map((id) => {
        const mine = hq.approverAreas[id] ?? [];
        return (
          <div key={id} className="row" role="group" aria-label={`What ${names.person(id)} can approve`}>
            <b className="approve-name">{names.person(id)}</b>
            {areas.map((area) => (
              <button
                key={area}
                type="button"
                className="chip"
                aria-pressed={mine.includes(area)}
                onClick={() => void hq.setApproverAreas(id, mine.includes(area) ? mine.filter((item) => item !== area) : [...mine, area]).catch(() => undefined)}
              >
                {area === COMPANY_AREA ? "Company" : names.brand(area)}
              </button>
            ))}
          </div>
        );
      })}
    </details>
  );
}
