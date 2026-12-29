import { useEffect, useState } from "react";
import { dueOf } from "../lib/due";
import { DueSelect } from "./ui/DueSelect";
import { canApproveRoutine, type Action } from "../../orchestrator/core/actions.mjs";
import { formatDay, formatStamp, kolkataDay } from "../lib/dates";
import { useHqContext } from "../lib/hq";
import { ACTION_STATUS_LABEL } from "../lib/labels";
import { answer, instruction, withDirectives } from "../lib/messages";
import { AGENT_STATE_LABEL, REPORTS_TO, agentState, brandOfAgent } from "../lib/orbit";
import { ActionCard } from "./ApprovalsPanel";
import { MessageForm } from "./AgentsPanel";
import { makeTask, sortForDesk } from "./TaskList";
import { AgeBadge } from "./ui/AgeBadge";
import { useProof } from "./ui/ProofDialog";
import { TaskDrawer } from "./ui/TaskDrawer";
import { ViaBadge } from "./ui/ViaBadge";

/** Everything about one agent: what it is doing, what it needs, and a line to give it work. */
export function AgentDrawer({ agentId, onOpen, onClose }: { agentId: string; onOpen: (id: string) => void; onClose: () => void }) {
  const hq = useHqContext();
  const { finish } = useProof();
  const { data } = hq;
  const [taskId, setTaskId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [busy, setBusy] = useState(false);
  const today = kolkataDay();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !taskId) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, taskId]);

  const agent = data.agents.find((item) => item.id === agentId);
  if (!agent) return null;
  const state = agentState(agent, data.actions, data.tasks);
  const parent = REPORTS_TO[agent.id];
  const parentAgent = data.agents.find((item) => item.id === parent);
  const team = data.agents.filter((item) => REPORTS_TO[item.id] === agent.id);
  const tasks = data.tasks.filter((task) => task.ownerId === agent.id);
  const open = sortForDesk(tasks.filter((task) => task.status === "open"), today);
  const closed = tasks.filter((task) => task.status === "done").sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? "")).slice(0, 5);
  const unowned = data.tasks.filter((task) => task.status === "open" && task.ownerId === "unassigned");
  const log = withDirectives(data.actions, data.directives).filter((item) => item.actor === agent.id || (item.kind === "instruction" && (item.target === agent.id || item.target === "all")));
  const pending = log.filter((item) => item.status === "proposed");
  const answers = log.filter((item) => item.kind === "question");
  const recent = log.filter((item) => item.status !== "proposed" && item.kind !== "question").sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 10);
  const parked = agent.mode === "parked";

  return (
    <>
      <div className="drawer-back" onClick={onClose}>
        <aside className="drawer agent-drawer" role="dialog" aria-label={agent.name} onClick={(event) => event.stopPropagation()}>
          <header className="agent-top">
            <h3>{agent.name}</h3>
            <button type="button" className="ghost" onClick={onClose}>Close</button>
          </header>
          <p className="agent-meta">
            <span className={`agent-dot state-${state}`} />
            {AGENT_STATE_LABEL[state]}
            {parentAgent ? <> · Reports to <button type="button" className="wf-link" onClick={() => onOpen(parentAgent.id)}>{parentAgent.name}</button></> : parent ? ` · Reports to ${parent}` : null}
          </p>
          <p>{agent.focus}</p>
          {canApproveRoutine(hq.approver) ? (
            <div className="agent-mode" role="group" aria-label="Active or parked">
              <button type="button" className="chip" aria-pressed={!parked} onClick={() => (parked ? void hq.setAgentMode(agent, "active").catch(() => undefined) : undefined)}>Active</button>
              <button type="button" className="chip" aria-pressed={parked} onClick={() => (parked ? undefined : void hq.setAgentMode(agent, "parked").catch(() => undefined))}>Parked</button>
              {parked ? <span className="meta">Anything it does while parked waits for approval.</span> : null}
            </div>
          ) : null}

          {hq.isAdmin ? (
            <form
              className="agent-give"
              onSubmit={(event) => {
                event.preventDefault();
                if (!title.trim() || !dueDate) return;
                setBusy(true);
                const task = makeTask({ title: title.trim(), ownerId: agent.id, givenDate: today, dueDate: dueOf(dueDate), brand: brandOfAgent(agent.id) });
                void hq.saveTask(task, `Assigned to ${agent.name}`)
                  .then(() => { setTitle(""); setDueDate(""); })
                  .catch(() => undefined)
                  .finally(() => setBusy(false));
              }}
            >
              <h4>Give a task</h4>
              <input aria-label="Task" placeholder={`What should ${agent.name} do?`} value={title} maxLength={180} onChange={(event) => setTitle(event.target.value)} />
              <div className="row">
                <DueSelect value={dueDate} onChange={setDueDate} />
                <button type="submit" className="primary" disabled={busy || !title.trim() || !dueDate}>Give task</button>
              </div>
              {unowned.length ? (
                <select
                  aria-label="Give a task that has no owner"
                  value=""
                  onChange={(event) => {
                    const task = unowned.find((item) => item.id === event.target.value);
                    if (task) void hq.reassignTask(task, agent.id).catch(() => undefined);
                  }}
                >
                  <option value="">Or pick one of {unowned.length} with no owner</option>
                  {unowned.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
                </select>
              ) : null}
            </form>
          ) : null}

          {pending.length ? (
            <section>
              <h4>Needs approval ({pending.length})</h4>
              <div className="stack">{pending.map((item) => <ActionCard key={item.id} action={item} />)}</div>
            </section>
          ) : null}

          {agent.waitingOnFounder.length ? (
            <section>
              <h4>Waiting on the founder</h4>
              <ul className="wf-list">
                {agent.waitingOnFounder.map((item) => (
                  <WaitingItem key={item} agentId={agent.id} item={item} reply={answers.find((row) => row.summary === item)} canEdit={hq.canEdit} onSave={hq.saveMessage} />
                ))}
              </ul>
            </section>
          ) : null}

          <section>
            <h4>Open tasks ({open.length})</h4>
            {open.length ? (
              <ul className="agent-tasks">
                {open.map((task) => (
                  <li key={task.id}>
                    <button type="button" className="agent-task" onClick={() => setTaskId(task.id)}>
                      <span>{task.title}</span>
                      <ViaBadge via={task.via} />
                      <AgeBadge task={task} today={today} />
                    </button>
                    {hq.isAdmin ? <button type="button" className="ghost" aria-label={`Mark ${task.title} done`} onClick={() => void finish(task).catch(() => undefined)}>Done</button> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="empty">Nothing open.</p>}
            {closed.length ? (
              <details>
                <summary>Recently finished ({closed.length})</summary>
                <ul className="agent-tasks">
                  {closed.map((task) => (
                    <li key={task.id}>
                      <button type="button" className="agent-task" onClick={() => setTaskId(task.id)}>
                        <span>{task.title}</span>
                        <span className="meta">{task.closedAt ? formatDay(kolkataDay(new Date(task.closedAt))) : ""}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>

          {team.length ? (
            <section>
              <h4>Its team</h4>
              <div className="row">
                {team.map((item) => <button key={item.id} type="button" className="chip" onClick={() => onOpen(item.id)}>{item.name}</button>)}
              </div>
            </section>
          ) : null}

          {hq.canEdit ? (
            <section>
              <h4>Message</h4>
              <MessageForm label={`Message to ${agent.name}`} onSend={(text) => hq.saveMessage(instruction({ agentId: agent.id, text, now: new Date().toISOString() }))} />
            </section>
          ) : null}

          {recent.length ? (
            <section>
              <h4>Recent activity</h4>
              <ul className="agent-log">
                {recent.map((item) => (
                  <li key={item.id}>
                    <span>{item.summary}</span>
                    <span className="meta">{ACTION_STATUS_LABEL[item.status]} · {formatStamp(item.createdAt)}</span>
                    {item.result ? <span className="meta">{item.result}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <p className="meta">Last update from the agent: {agent.updatedAt ? formatStamp(agent.updatedAt) : "none yet"}</p>
        </aside>
      </div>
      {taskId ? <TaskDrawer taskId={taskId} onClose={() => setTaskId(null)} /> : null}
    </>
  );
}

/** One thing an agent is waiting on. Approve in one click, or reply with a note. */
function WaitingItem({
  agentId,
  item,
  reply,
  canEdit,
  onSave,
}: {
  agentId: string;
  item: string;
  reply: Action | undefined;
  canEdit: boolean;
  onSave: (action: Action) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const send = (body: string) => {
    const now = new Date().toISOString();
    setBusy(true);
    void onSave(answer({ id: reply?.id, createdAt: reply?.createdAt, agentId, text: item, now }, body))
      .then(() => setEditing(false))
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  return (
    <li className={reply ? "wf is-answered" : "wf"}>
      <span className="wf-text">{item}</span>
      {reply && !editing ? (
        <span className="wf-answer">
          <b>{reply.note ? "Replied" : "Approved"}</b>
          {reply.note ? <em>{reply.note}</em> : null}
          {canEdit ? <button type="button" className="wf-link" onClick={() => { setNote(reply.note ?? ""); setEditing(true); }}>Change</button> : null}
        </span>
      ) : null}
      {canEdit && !reply && !editing ? (
        <span className="wf-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => send("")}>Approve</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => setEditing(true)}>Reply</button>
        </span>
      ) : null}
      {canEdit && editing ? (
        <form className="wf-reply" onSubmit={(event) => { event.preventDefault(); if (note.trim()) send(note.trim()); }}>
          <textarea autoFocus rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Your answer, edits or conditions" aria-label={`Reply about: ${item}`} />
          <span className="wf-actions">
            <button type="submit" className="primary" disabled={busy || !note.trim()}>Send</button>
            {reply?.note ? <button type="button" className="ghost" disabled={busy} onClick={() => send("")}>Approve instead</button> : null}
            <button type="button" className="ghost" onClick={() => setEditing(false)}>Cancel</button>
          </span>
        </form>
      ) : null}
    </li>
  );
}
