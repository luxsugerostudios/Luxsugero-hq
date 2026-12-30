import type { People } from "./text.ts";

export type GoogleKey = { client_email: string; private_key: string; project_id: string };

export type Config = {
  signingSecret: string;
  botToken: string;
  google: GoogleKey;
  team: string;
  people: People;
};

type Env = Record<string, string | undefined>;

function parse(text: string | undefined): any {
  try {
    return JSON.parse(text ?? "");
  } catch {
    // The parser's message quotes the secret, so it is dropped.
    return null;
  }
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isMap = (value: unknown): boolean => !!value && typeof value === "object" && !Array.isArray(value);

function googleKey(text: string | undefined): GoogleKey | null {
  const key = parse(text);
  const fields = [key?.client_email, key?.private_key, key?.project_id];
  return fields.every(isText) ? key : null;
}

function slackTeam(text: string | undefined): { team: string; people: People } | null {
  const value = parse(text);
  if (!isText(value?.team) || !isMap(value.people)) return null;
  const linked = Object.values<any>(value.people).every((person) => isText(person?.id) && isText(person?.name));
  return linked ? value : null;
}

/** The four secrets, or the names of the ones that are missing or unreadable. */
export function readConfig(env: Env): { config: Config | null; missing: string[] } {
  const signingSecret = env.SLACK_SIGNING_SECRET;
  const botToken = env.SLACK_BOT_TOKEN;
  const google = googleKey(env.GOOGLE_KEY);
  const team = slackTeam(env.SLACK_TEAM);
  const read = { SLACK_SIGNING_SECRET: signingSecret, SLACK_BOT_TOKEN: botToken, GOOGLE_KEY: google, SLACK_TEAM: team };
  const missing = Object.entries(read)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (!signingSecret || !botToken || !google || !team) return { config: null, missing };
  return { config: { signingSecret, botToken, google, team: team.team, people: team.people }, missing };
}
