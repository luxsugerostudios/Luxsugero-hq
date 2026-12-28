import type { ActionKind, ActionStatus } from "../../orchestrator/core/actions.mjs";
import type { BrandStatus, Stage, Temperature } from "./types";

export const STAGE_LABEL: Record<Stage, string> = {
  new: "New",
  contacted: "Contacted",
  meet_booked: "Meet booked",
  proposal: "Proposal",
  deposit: "Deposit",
  won: "Won",
  lost: "Lost",
};

export const TEMPERATURE_LABEL: Record<Temperature, string> = {
  hot: "Hot",
  warm: "Warm",
  cold: "Cold",
};

export const BRAND_STATUS_LABEL: Record<BrandStatus, string> = {
  active: "Active",
  paused: "Paused",
  "founder-led": "Founder-led",
};

export const ACTION_KIND_LABEL: Record<ActionKind, string> = {
  read: "Looked something up",
  memory: "Updated its notes",
  internal_msg: "Team message",
  write: "Change in our tools",
  script: "Run a script",
  external_draft: "Email draft",
  announcement: "Team announcement",
  finance: "Finance",
  hr: "HR",
  delete: "Delete something",
  question: "Question for the founder",
  instruction: "Message from the founder",
};

export const ACTION_STATUS_LABEL: Record<ActionStatus, string> = {
  proposed: "Waiting",
  approved: "Approved",
  answered: "Answered",
  rejected: "Rejected",
  expired: "Expired",
  done: "Done",
  failed: "Failed",
};
