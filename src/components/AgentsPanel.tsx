import { useState } from "react";
import { useHqContext } from "../lib/hq";
import { loadSeed } from "../lib/map";
import { directiveToAction, instruction } from "../lib/messages";
import { AGENT_STATE_LABEL, agentState, agentTree, type AgentBranch } from "../lib/orbit";
import type { Agent } from "../lib/types";
import { AgentDrawer } from "./AgentDrawer";
import { AgentOrbit } from "./AgentOrbit";

export function AgentsPanel() {
  const { data, canEdit, saveMessage } = useHqContext();
  const [openId, setOpenId] = useState<string | null>(null);
  const tree = agentTree(data.agents);
  const branches = (rows: AgentBranch[]) => rows.map((branch) => <Branch key={branch.head.id} branch={branch} onOpen={setOpenId} />);
  const parked = data.agents.filter((agent) => agent.mode === "parked").length;

  return (
    <section aria-labelledby="agents-heading">
      <div className="section-head big-head">
        <h2 id="agents-heading">Agents</h2>
        <p className="meta">
          {data.agents.length} agents{parked ? `, ${parked} parked` : ""}. Select one to see its tasks or give it work.
        </p>
      </div>
      <MissingAgents />
      <OldMessages />
      <div className="tree">
        <div className="tree-tier is-hq">{branches(tree.hq)}</div>
        <h3 className="kicker">Brand PMs</h3>
        <div className="tree-tier">{branches(tree.pms)}</div>
        <h3 className="kicker">Departments</h3>
        <div className="tree-tier">{branches(tree.departments)}</div>
      </div>
      {canEdit ? (
        <details className="tree-all">
          <summary>Message every agent</summary>
          <MessageForm label="Message to every agent" onSend={(text) => saveMessage(instruction({ agentId: "all", text, now: new Date().toISOString() }))} />
        </details>
      ) : null}
      <h3 className="list-head">Orbit</h3>
      <AgentOrbit />
      {openId ? <AgentDrawer key={openId} agentId={openId} onOpen={setOpenId} onClose={() => setOpenId(null)} /> : null}
    </section>
  );
}

function Branch({ branch, onOpen }: { branch: AgentBranch; onOpen: (id: string) => void }) {
  const reels = branch.team.filter((agent) => agent.id.startsWith("reel-"));
  const rest = branch.team.filter((agent) => !agent.id.startsWith("reel-"));
  const list = (agents: Agent[]) => (
    <ul className="tree-team">
      {agents.map((agent) => <li key={agent.id}><Node agent={agent} onOpen={onOpen} /></li>)}
    </ul>
  );
  return (
    <div className="tree-branch">
      <Node agent={branch.head} onOpen={onOpen} head />
      {rest.length ? list(rest) : null}
      {reels.length ? <><p className="tree-sub">Reel Studio</p>{list(reels)}</> : null}
    </div>
  );
}

function Node({ agent, onOpen, head = false }: { agent: Agent; onOpen: (id: string) => void; head?: boolean }) {
  const { data } = useHqContext();
  const state = agentState(agent, data.actions, data.tasks);
  const open = data.tasks.filter((task) => task.ownerId === agent.id && task.status === "open").length;
  return (
    <button type="button" className={`tree-node state-${state}${head ? " is-head" : ""}`} onClick={() => onOpen(agent.id)}>
      <span className="tree-name">{agent.name}</span>
      <span className="tree-state">{AGENT_STATE_LABEL[state]}</span>
      {open ? <span className="pill" aria-label={`${open} open tasks`}>{open}</span> : null}
    </button>
  );
}

export function MessageForm({ label, onSend }: { label: string; onSend: (text: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="tree-message"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        setBusy(true);
        void onSend(text.trim()).then(() => setText("")).catch(() => undefined).finally(() => setBusy(false));
      }}
    >
      <textarea aria-label={label} placeholder={label} value={text} onChange={(event) => setText(event.target.value)} maxLength={2000} rows={2} />
      <button type="submit" className="primary" disabled={busy || !text.trim()}>Save message</button>
    </form>
  );
}

/** Agents that exist in the roster file but not in HQ yet. */
function MissingAgents() {
  const { data, canEdit, addAgents } = useHqContext();
  const [busy, setBusy] = useState(false);
  if (!canEdit) return null;
  const known = new Set(data.agents.map((agent) => agent.id));
  const missing = loadSeed().agents.filter((agent) => !known.has(agent.id));
  if (!missing.length) return null;
  return (
    <div className="banner tree-banner">
      <p>
        <b>{missing.length} agents are not in HQ yet:</b>{" "}
        {missing.map((agent) => (agent.mode === "parked" ? `${agent.name} (parked)` : agent.name)).join(", ")}.
      </p>
      <button type="button" className="primary" disabled={busy} onClick={() => { setBusy(true); void addAgents(missing).catch(() => undefined).finally(() => setBusy(false)); }}>
        Add {missing.length} agents
      </button>
    </div>
  );
}

function OldMessages() {
  const { data, canEdit, logState, moveDirectives } = useHqContext();
  const [busy, setBusy] = useState(false);
  if (!canEdit || logState !== "ready") return null;
  const known = new Set(data.actions.map((item) => item.id));
  const left = data.directives.filter((item) => !known.has(directiveToAction(item).id)).length;
  if (!left) return null;
  return (
    <div className="banner tree-banner">
      <p>{left} earlier {left === 1 ? "message" : "messages"} to agents {left === 1 ? "is" : "are"} not in the activity log.</p>
      <button type="button" className="ghost" disabled={busy} onClick={() => { setBusy(true); void moveDirectives().catch(() => undefined).finally(() => setBusy(false)); }}>
        Copy to the log
      </button>
    </div>
  );
}
