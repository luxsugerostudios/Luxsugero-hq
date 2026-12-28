import type { Action } from "../../orchestrator/core/actions.mjs";
import type { Directive } from "./types.ts";

type Message = { id?: string; agentId: string; text: string; now: string; createdAt?: string };

function base({ id, text, now, createdAt }: Message): Action {
  return {
    id: id ?? crypto.randomUUID(),
    actor: "founder",
    kind: "instruction",
    summary: text,
    detail: "",
    target: "",
    brand: null,
    status: "approved",
    private: true,
    routineId: null,
    alreadyDone: false,
    approver: "founder",
    approverKind: "human",
    decidedAt: now,
    note: null,
    result: null,
    proofUrl: null,
    createdAt: createdAt ?? now,
    updatedAt: now,
  };
}

/** Something the founder tells one agent ("all" for every agent) to do. */
export function instruction(message: Message): Action {
  return { ...base(message), target: message.agentId };
}

/** The founder's answer to something an agent is waiting on. No note means approved. */
export function answer(message: Message, note: string): Action {
  return { ...base(message), actor: message.agentId, kind: "question", target: "founder", status: note ? "answered" : "approved", note: note || null };
}

/** Messages saved before the activity log used one text field for both kinds. */
export function directiveToAction(directive: Directive): Action {
  const { agentId, createdAt, updatedAt } = directive;
  const reply = /^Re: (.+)\n(?:Decision: Approved|Note: ([\s\S]*))$/.exec(directive.text);
  const message = { id: `dir-${directive.id}`, agentId, now: updatedAt, createdAt, text: reply ? reply[1] : directive.text };
  const action = reply ? answer(message, reply[2]?.trim() ?? "") : instruction(message);
  return { ...action, status: directive.status === "done" ? "done" : action.status, result: directive.response };
}

/** The log, plus any old messages not copied into it yet. */
export function withDirectives(actions: Action[], directives: Directive[]): Action[] {
  const known = new Set(actions.map((item) => item.id));
  return [...actions, ...directives.map(directiveToAction).filter((item) => !known.has(item.id))];
}
