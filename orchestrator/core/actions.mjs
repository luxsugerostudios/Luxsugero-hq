/**
 * Approval rules for what AI agents do. Pure functions with no HQ or Firebase
 * imports. scripts/push-data.mjs applies them to everything the bot writes, and
 * firestore.rules mirrors canApprove for people deciding in HQ.
 */
export const ACTION_KINDS = [
    "read",
    "memory",
    "internal_msg",
    "write",
    "script",
    "external_draft",
    "announcement",
    "finance",
    "hr",
    "delete",
    "question",
    "instruction",
];
export const ACTION_STATUSES = ["proposed", "approved", "answered", "rejected", "expired", "done", "failed"];
export const TIER = {
    read: "free",
    memory: "free",
    internal_msg: "free",
    write: "routine",
    script: "routine",
    external_draft: "person",
    announcement: "person",
    finance: "person",
    hr: "person",
    delete: "person",
    question: "person",
    instruction: "person",
};
/** Only the founder and the operations head can read these. */
export const PRIVATE_KINDS = ["finance", "hr", "question", "instruction"];
/** What a person with their own area may decide, inside that area. */
export const SCOPED_KINDS = ["internal_msg", "write", "script", "external_draft"];
/** Only the founder decides these. */
export const FOUNDER_KINDS = ["finance", "question", "instruction"];
/** Internal and reversible, so Claude may decide them. */
export const CLAUDE_KINDS = ["internal_msg", "write"];
/** The area name for work that belongs to no brand. */
export const COMPANY_AREA = "company";
export function canApprove(who, action) {
    if (!who)
        return false;
    if (who.role === "founder")
        return true;
    if (who.role === "claude")
        return CLAUDE_KINDS.includes(action.kind);
    if (who.role === "senior")
        return !FOUNDER_KINDS.includes(action.kind);
    return SCOPED_KINDS.includes(action.kind) && who.areas.includes(action.brand ?? COMPANY_AREA);
}
export function canApproveRoutine(who) {
    return who?.role === "founder" || who?.role === "senior";
}
/** Decisions can be changed until the agent has acted on them. */
export function isDecidable(action) {
    return action.status === "proposed" || action.status === "approved" || action.status === "rejected";
}
export function decisionFields(who, verdict, note, now) {
    return {
        status: verdict,
        approver: who.id,
        approverKind: who.role === "claude" ? "claude" : "human",
        decidedAt: now,
        note: note.trim() || null,
        updatedAt: now,
    };
}
export function isRoutineApproved(routine) {
    return routine.active && Boolean(routine.version) && routine.approvedVersion === routine.version;
}
function routineCovers(routine, actor, kind) {
    return Boolean(routine &&
        isRoutineApproved(routine) &&
        routine.agentId === actor &&
        routine.kinds.includes(kind) &&
        (TIER[kind] === "routine" || TIER[kind] === "free"));
}
/**
 * Turn an agent's report into what the log should say. Work done without an
 * approval is never dropped: it goes to the queue marked alreadyDone, so a
 * person always finds out.
 */
export function recordReport(report, current, context) {
    const { parked, routine, now } = context;
    const finished = report.status !== "proposed";
    const outcome = { result: report.result ?? null, proofUrl: report.proofUrl ?? null, updatedAt: now };
    if (current) {
        if (!finished)
            return { write: null, warning: `${report.id} is already in the log, so its wording was not changed` };
        if (current.status === "done" || current.status === "failed")
            return { write: null, warning: null };
        if (current.status === "approved" || current.status === "answered") {
            return { write: { status: report.status, ...outcome }, warning: null };
        }
        return {
            write: { status: "proposed", alreadyDone: true, ...outcome },
            warning: `${report.id} was done without approval (it was ${current.status}). It is in the queue for a person to check`,
        };
    }
    const { actor, kind, summary } = report;
    if (!actor || !kind || !summary)
        return { write: null, warning: `${report.id} is new, so it needs actor, kind and summary` };
    const covered = !parked && routineCovers(routine, actor, kind);
    const allowed = covered || (!parked && TIER[kind] === "free");
    const base = {
        id: report.id,
        actor,
        kind,
        summary,
        detail: report.detail ?? "",
        target: report.target ?? "",
        brand: report.brand ?? null,
        status: "proposed",
        private: PRIVATE_KINDS.includes(kind),
        routineId: report.routineId ?? null,
        alreadyDone: false,
        approver: null,
        approverKind: null,
        decidedAt: null,
        note: null,
        result: null,
        proofUrl: null,
        createdAt: report.createdAt ?? now,
        updatedAt: now,
    };
    if (allowed) {
        const approval = covered && routine ? { approver: routine.approvedBy, approverKind: "routine", decidedAt: now } : {};
        return { write: { ...base, ...approval, ...outcome, status: finished ? report.status : "approved" }, warning: null };
    }
    if (!finished)
        return { write: base, warning: null };
    return {
        write: { ...base, ...outcome, alreadyDone: true },
        warning: `${report.id} was done without approval${parked ? " by a parked agent" : ""}. It is in the queue for a person to check`,
    };
}
/** A task may only become done with proof. Returns why not, or null when it is fine. */
export function doneWithoutProof(next, current, proofExists) {
    if (next.status !== "done" || current?.status === "done")
        return null;
    const proofId = next.proofId ?? current?.proofId ?? null;
    if (!proofId)
        return "it has no proof";
    return proofExists(proofId) ? null : "its proof is not in attachments";
}
