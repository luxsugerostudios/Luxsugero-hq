/**
 * Approval rules for what AI agents do. Pure functions with no HQ or Firebase
 * imports. scripts/push-data.mjs applies them to everything the bot writes, and
 * firestore.rules mirrors canApprove for people deciding in HQ.
 */
export declare const ACTION_KINDS: readonly ["read", "memory", "internal_msg", "write", "script", "external_draft", "announcement", "finance", "hr", "delete", "question", "instruction"];
export type ActionKind = (typeof ACTION_KINDS)[number];
export declare const ACTION_STATUSES: readonly ["proposed", "approved", "answered", "rejected", "expired", "done", "failed"];
export type ActionStatus = (typeof ACTION_STATUSES)[number];
/** free: logged only. routine: approve the routine once. each: approve every one. person: always a person, every one. */
export type Tier = "free" | "routine" | "each" | "person";
export declare const TIER: Record<ActionKind, Tier>;
/** Only the founder and the operations head can read these. */
export declare const PRIVATE_KINDS: readonly ActionKind[];
/** What a person with their own area may decide, inside that area. */
export declare const SCOPED_KINDS: readonly ActionKind[];
/** Only the founder decides these. */
export declare const FOUNDER_KINDS: readonly ActionKind[];
/** Internal and reversible, so Claude may decide them. */
export declare const CLAUDE_KINDS: readonly ActionKind[];
export type Action = {
    id: string;
    /** Who does it: an agent id, or a person id for an instruction. */
    actor: string;
    kind: ActionKind;
    summary: string;
    detail: string;
    /** Where it lands: "Notion", "Slack #team", or the agent an instruction is for. */
    target: string;
    brand: string | null;
    status: ActionStatus;
    private: boolean;
    routineId: string | null;
    /** The agent did this before anyone approved it. */
    alreadyDone: boolean;
    approver: string | null;
    approverKind: "human" | "claude" | "routine" | null;
    decidedAt: string | null;
    note: string | null;
    result: string | null;
    proofUrl: string | null;
    createdAt: string;
    updatedAt: string;
};
export type Routine = {
    id: string;
    name: string;
    agentId: string;
    trigger: string;
    kinds: ActionKind[];
    instructions: string;
    /** Changes whenever the instructions, agent, trigger or kinds change. */
    version: string;
    approvedVersion: string | null;
    approvedBy: string | null;
    approvedAt: string | null;
    active: boolean;
    updatedAt: string;
};
export type Approver = {
    role: "founder";
    id: string;
} | {
    role: "senior";
    id: string;
} | {
    role: "scoped";
    id: string;
    areas: string[];
} | {
    role: "claude";
    id: "claude";
};
/** The area name for work that belongs to no brand. */
export declare const COMPANY_AREA = "company";
export declare function canApprove(who: Approver | null, action: Pick<Action, "kind" | "brand">): boolean;
export declare function canApproveRoutine(who: Approver | null): boolean;
/** Decisions can be changed until the agent has acted on them. */
export declare function isDecidable(action: Pick<Action, "status">): boolean;
export declare function decisionFields(who: Approver, verdict: "approved" | "rejected", note: string, now: string): {
    status: "approved" | "rejected";
    approver: string;
    approverKind: "claude" | "human";
    decidedAt: string;
    note: string | null;
    updatedAt: string;
};
export declare function isRoutineApproved(routine: Pick<Routine, "active" | "approvedVersion" | "version">): boolean;
/** What the bot may send. Everything about approval is worked out here, never taken from the bot. */
export type Report = {
    id: string;
    actor?: string;
    kind?: ActionKind;
    summary?: string;
    detail?: string;
    target?: string;
    brand?: string | null;
    routineId?: string | null;
    status: "proposed" | "done" | "failed";
    result?: string | null;
    proofUrl?: string | null;
    createdAt?: string;
    updatedAt?: string;
};
export type Recorded = {
    write: Partial<Action> | null;
    warning: string | null;
};
/**
 * Turn an agent's report into what the log should say. Work done without an
 * approval is never dropped: it goes to the queue marked alreadyDone, so a
 * person always finds out.
 */
export declare function recordReport(report: Report, current: Action | null, context: {
    parked: boolean;
    routine: Routine | null;
    now: string;
}): Recorded;
/** A task may only become done with proof. Returns why not, or null when it is fine. */
export declare function doneWithoutProof(next: {
    status?: string;
    proofId?: string | null;
}, current: {
    status?: string;
    proofId?: string | null;
} | null, proofExists: (id: string) => boolean): string | null;
