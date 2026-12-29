# Luxsugero HQ

One dashboard for Luxsugero Stays, Luxskybox, Forest & Hills, and Braj Murliwala.

Anyone with the link can view. Only the verified Google account `luxsugerostudios@gmail.com` can edit. That lock is enforced in [`firestore.rules`](firestore.rules), not only in the UI.

Live site, once GitHub Pages is enabled: <https://luxsugerostudios.github.io/Luxsugero-hq/>

The Firebase web config in [`src/firebaseConfig.ts`](src/firebaseConfig.ts) is the public client config for project `luxsugero-hq`. It is safe to commit. It is not a service-account key.

Until `firestore.rules` is published, Firestore is in production mode (default deny). The site still renders **seed data, read only**, and says that Firestore is locked.

![Luxsugero HQ read-only seed view](docs/readonly-dashboard.png)

## Screens

Tasks, agents, pipeline, and brands. Big counts first. An open task is late once its due date has passed. A task with no due date is late after 3 days open. Days are calendar days in Asia/Kolkata.

Public lead cards show an anonymous code (`SKY-PT-01`), stage, hot/warm/cold, and days since last contact. Names, sources, emails, and phones are not on those cards.

## 1. Publish Firestore rules

The rules file is self-contained. Paste the whole file, then publish. Do this before expecting the live site to read or write Firestore.

1. Open [Firebase console](https://console.firebase.google.com/) → project **luxsugero-hq**.
2. **Firestore Database** → **Rules**.
3. Replace the default deny rules with the full contents of [`firestore.rules`](firestore.rules).
4. **Publish**.

Or, with the Firebase CLI, from this repo:

```bash
npx firebase-tools deploy --only firestore:rules,firestore:indexes --project luxsugero-hq
```

The app uses the **default** database in **asia-south1**. No composite indexes are required. [`firestore.indexes.json`](firestore.indexes.json) is an empty set so a CLI deploy does not invent indexes.

Google sign-in is already enabled, and `luxsugerostudios.github.io` is already an authorized domain. For sign-in on your laptop, also add `localhost` under **Authentication → Settings → Authorized domains**.

What the rules do:

- `people`, `agents`, `brands`, and `leads` are world-readable. `tasks`, their history, and `inbox` are for the signed-in team.
- Writes on those collections require `request.auth.token.email == 'luxsugerostudios@gmail.com'` and `request.auth.token.email_verified == true`.
- Public `leads` documents cannot contain name, email, phone, source, or price fields.
- `directives` (founder messages from before the activity log) are readable and writable only by that account.
- `actions` and `routines` are readable by admins and approvers. Finance, HR and founder messages are readable by the founder and Hari Om only.
- `private/vault/leads/{code}` (real lead name, source, note, email, phone) is readable and writable only by that account. The whole `private` tree is founder-only.

## 2. Enable GitHub Pages

1. On GitHub, open **luxsugerostudios/Luxsugero-hq → Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Merge this project to `main`.

[`.github/workflows/pages.yml`](.github/workflows/pages.yml) runs on every push to `main`: test, seed check, `npm run build`, then deploy `dist/` to Pages. The Vite `base` is `/Luxsugero-hq/`, which matches the project-site URL.

The first run creates the `github-pages` environment. If the environment asks for approval, approve it once.

## 3. Load the seed

The Admin SDK bypasses security rules, so you can load data before or after publishing rules. Viewers only see it after the rules allow public read.

1. Firebase console → **Project settings → Service accounts → Generate new private key**.
2. Save the JSON **outside this repo**. Never commit it.
3. From the repo root:

```bash
npm install
export GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/luxsugero-hq-bot.json
node scripts/push-data.mjs seed/seed.json
node scripts/push-data.mjs seed/roles.json
```

`FIREBASE_PROJECT_ID` defaults to `luxsugero-hq`.

### Fill `config/roles`

Do this in the Firebase console (**Firestore → config → roles**) or by editing a local copy of `seed/roles.json` and pushing it. Use lowercase emails. Do not commit the real addresses.

1. Keep `luxsugerostudios@gmail.com` as the first admin.
2. Replace the empty string in `admins` with Hari Om's Google email, also lowercase.
3. Replace each `members` key and set the person id:

| Placeholder key | Set the value to |
|---|---|
| `PASTE_HARI_OM_GMAIL` | `hari-om` |
| `PASTE_SHRISHTI_GMAIL` | `shrishti` |
| `PASTE_MAYANK_GMAIL` | `mayank` |
| `PASTE_INTIKHAB_GMAIL` | `intikhab` |
| `PASTE_GAURAV_GMAIL` | `gaurav` |

Admins (Hari Om and Shrishti) need their email in **both** `admins` and `members` (values `hari-om`, `shrishti`). Admins can assign, edit and delete tasks and log daily standups. An empty member value does not grant access. Publish `firestore.rules` before expecting the new permissions to apply.

## Public view and Kraya

The presentation route is `#/public` (for example `https://luxsugerostudios.github.io/Luxsugero-hq/#/public`). It reads only `public/snapshot`. That document has open, overdue, and shipped counts, brand names and status, crew first names and titles, task counts per person and per day, the orbit names, and Kraya stage counts. It has no task titles, emails, notes, history, inbox, prices, or lead names.

A signed-in admin republishes `public/snapshot` from the dashboard. From the HQ machine, with the service-account JSON kept outside the repo:

```bash
export GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/outside/the/repo.json
node scripts/publish-public-snapshot.mjs
```

Kraya itself is not called from the browser or from that script. The server sync writes `pipeline/skybox` and `pipeline/fnh` as `{ brand, source: "kraya", account, stages: [{ name, count }], total, syncedAt }`. Signed-in team members can read those docs. Everyone else sees the counts only after they are copied into `public/snapshot`.

Publish the rules before the new reads and the snapshot write will succeed:

```bash
npx firebase-tools deploy --only firestore:rules --project luxsugero-hq
```

Human titles and who reports to whom live in `ORG` in `src/lib/orbit.ts`. When someone leaves, add them to `LEAVERS` in `src/lib/leavers.ts`, take them out of `ORG` and `TEAM`, and delete their email from `config/roles`. Intern rotation dates live in `INTERN_ROTATION` in `src/lib/rotation.ts`. Agent `REPORTS_TO` lines are unchanged.

Example after filling (do not commit this):

```json
{
  "admins": ["luxsugerostudios@gmail.com", "hari@gmail.com"],
  "members": {
    "hari@gmail.com": "hari-om",
    "mayank@gmail.com": "mayank"
  }
}
```

Check a file without writing:

```bash
node scripts/push-data.mjs --dry-run seed/seed.json
```

### Private lead identities

Real names and sources stay out of git. The public repo only has fake contacts in [`seed/private.seed.example.json`](seed/private.seed.example.json).

```bash
cp seed/private.seed.example.json seed/private.seed.json
# edit seed/private.seed.json locally, then:
node scripts/push-data.mjs seed/private.seed.json
```

`seed/private.seed.json` is gitignored.

## 4. How the HQ bot refreshes data

Each morning the bot writes a JSON file in the shape below and runs:

```bash
export GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/luxsugero-hq-bot.json
node scripts/push-data.mjs /absolute/path/today.json
```

Behavior:

- Upsert by id (`merge: true`). Fields you omit are left as they are. Arrays you send replace the whole array.
- Records missing from the file are **not** deleted.
- `"_delete": true` on a record deletes that document. Example: `{ "id": "task-old", "_delete": true }`.
- The script refuses public leads that carry a name, source, email, phone, or price, and refuses emails or currency in public text.
- It prints counts only. It does not print names or directive text.
- What agents do goes in `actions`. See "Actions and routines" below. `directives` is kept only so old messages can be copied into the log.
- A task pushed as `done` without proof is not closed. The script lists it as "needs attention" and saves the rest of the file.
- A new task without an owner or a due date is saved and listed the same way, so the bot can ask for what is missing.
- A task closed as no longer needed is left alone until a person reopens it in HQ.
- Lead identity goes only under `private.leads`.

Partial morning file:

```json
{
  "agents": [
    {
      "id": "pm-skybox",
      "focus": "Follow the warm pipeline",
      "updatedAt": "2026-11-16T04:30:00.000Z"
    }
  ],
  "brands": [
    {
      "id": "skybox",
      "headlines": [
        { "label": "Warm leads", "value": "6" },
        { "label": "Deposits", "value": "0" }
      ]
    }
  ],
  "directives": [
    {
      "id": "directive-id",
      "status": "picked_up",
      "response": "Started",
      "updatedAt": "2026-11-16T05:00:00.000Z"
    }
  ]
}
```

Do not put customer names, emails, phones, or prices in `people`, `tasks`, `agents`, `brands`, or `leads`. Agent focus and brand headlines are public. Task titles are team-only.

## Firestore collections

Dates in public docs are strings: `YYYY-MM-DD` or an ISO timestamp ending in `Z`. The client sorts in the browser.

### `people/{id}`

Public read, founder write.

```json
{ "id": "hari-om", "name": "Hari Om", "role": "Project & sales head", "order": 1 }
```

Ids: `hari-om`, `shrishti`, `intikhab`, `mayank`, `gaurav`, `everyone`, `unassigned`.

### `tasks/{id}`

Team read, admin write. Members can update their own.

```json
{
  "id": "task-slack-tutorial",
  "title": "Share Slack tutorial with team",
  "ownerId": "hari-om",
  "givenDate": "2026-11-10",
  "dueDate": null,
  "status": "open",
  "closedAt": null,
  "longTerm": false,
  "flagAfterDays": null,
  "createdAt": "2026-11-10T04:30:00.000Z",
  "updatedAt": "2026-11-10T04:30:00.000Z"
}
```

`status` is `open` or `done`. `closedAt` is set when a task is marked done. `longTerm` and `flagAfterDays` are optional. Late (overdue) means the task is open and its `dueDate` is before today in Asia/Kolkata. With no `dueDate`, it is late when the calendar days since `givenDate` are greater than `flagAfterDays` when that number is set, otherwise 7 for a long-term task and 3 for the rest. A long-term task (`longTerm: true`, usually `flagAfterDays: 7`) shows a Long-term badge. Optional `note`, `brand` (`stays`, `skybox`, `fh`, `braj`), and `inboxId` can be added. Carried means open and the given date is before today.

Finished tasks carry proof. `proofId` is the id of a row in `attachments`; the link itself never goes on the task. `doneBy` and `doneByKind` (`person` or `agent`) say who did it, `proofCheck` is `pending`, `ok`, or `flagged`, `checker` is who looks at a flagged one, and `startedAt` is the first move to Doing. `dropped: true` on a done task means an admin closed it as no longer needed: it needs no proof and counts nowhere, and only a person can set or undo it. When the bot finishes a task it sends both rows in one file:

```json
{
  "attachments": [{ "id": "proof-task-1", "parentType": "task", "parentId": "task-1", "name": "Proof: carousel", "url": "https://drive.google.com/file/d/FILE_ID/view", "addedBy": "dept-content", "addedAt": "2026-12-28T09:00:00.000Z" }],
  "tasks": [{ "id": "task-1", "status": "done", "lane": "done", "closedAt": "2026-12-28T09:00:00.000Z", "updatedAt": "2026-12-28T09:00:00.000Z", "doneBy": "dept-content", "doneByKind": "agent", "proofId": "proof-task-1", "proofCheck": "pending", "checker": "hari-om" }]
}
```

The Drive folder each person files proof in is set in HQ under Insights, Person review, Proof folders. It is stored in `config/proofFolders`, which only the team can read.

Changes are logged at `tasks/{id}/history/{eventId}`:

```json
{ "personId": "hari-om", "action": "status", "summary": "Marked done", "at": "2026-11-16T04:30:00.000Z" }
```

`personId` is `hari-om` (or another roster id), `founder`, or `admin`. The log is for the team and must not contain an email.

### `config/roles`

Founder write only. Signed-in admins and members can read it. Shape:

```json
{
  "admins": ["luxsugerostudios@gmail.com", ""],
  "members": {
    "PASTE_HARI_OM_GMAIL": "",
    "PASTE_MAYANK_GMAIL": ""
  }
}
```

`admins` is a list of verified Google emails. `members` maps a Google email to a person id (`hari-om`, `shrishti`, `mayank`, `intikhab`, `gaurav`). Empty values grant nothing.

### `inbox/{id}`

The main bucket. Team read. Registered people can create. Status is `new`, `picked_up`, or `done`.

```json
{
  "id": "request-id",
  "title": "Review the layout",
  "details": "Pending set",
  "raisedBy": "mayank",
  "assignees": ["hari-om", "HQ"],
  "dueDate": null,
  "brand": "skybox",
  "status": "new",
  "response": null,
  "note": null,
  "taskId": null,
  "createdAt": "2026-11-16T04:30:00.000Z",
  "updatedAt": "2026-11-16T04:30:00.000Z"
}
```

`assignees` are person ids, `HQ`, or an agent id. `raisedBy` is a person id, `founder`, or `admin`. No email fields.

### `agents/{id}`

Public read, founder write.

```json
{
  "id": "hq-main",
  "name": "HQ Main Manager",
  "group": "HQ",
  "focus": "Awaiting first sync",
  "waitingOnFounder": [],
  "updatedAt": "2026-11-10T04:30:00.000Z",
  "order": 1
}
```

`group` is `HQ`, `Brand PM`, `Department`, or `Agent` (day-to-day work under a PM or department). Who reports to whom is `REPORTS_TO` in `src/lib/orbit.ts`, which draws the tree on the Agents page.

`mode` is `active` or `parked`, set in HQ by the founder or Hari Om. A new agent goes in `seed/seed.json` and `REPORTS_TO`; the founder then sees an "Add agents" button on the Agents page.

### `brands/{id}`

Public read, founder write. Ids: `skybox`, `stays`, `fh`, `braj`.

```json
{
  "id": "fh",
  "name": "Forest & Hills",
  "short": "F&H",
  "status": "founder-led",
  "summary": "Plotted land near Dehradun",
  "url": null,
  "headlines": [
    { "label": "Pipeline", "value": "0" },
    { "label": "Mode", "value": "On ask" }
  ],
  "waitingOnFounder": ["Agents act only on founder ask"],
  "order": 3
}
```

`status` is `active`, `paused`, or `founder-led`. Headline values are short public strings, not prices.

### `leads/{code}`

Public read, founder write. Anonymous. Code shape: `SKY-PT-01` (prefix `SKY` / `STY` / `FNH` / `BRJ`, ISO country, running number).

```json
{
  "code": "SKY-PT-01",
  "brand": "skybox",
  "stage": "meet_booked",
  "temperature": "hot",
  "country": "PT",
  "lastContactAt": "2026-11-14",
  "createdAt": "2026-11-10T04:30:00.000Z",
  "updatedAt": "2026-11-14T04:30:00.000Z"
}
```

`stage`: `new`, `contacted`, `meet_booked`, `proposal`, `deposit`, `won`, `lost`.

`temperature`: `hot`, `warm`, `cold`.

`brand`: `skybox`, `stays`, `fh`, `braj`.

### Actions and routines

The bot files what it wants to do, and what it did, with `scripts/push-data.mjs`:

```json
{
  "routines": [{ "id": "task-sync", "name": "Team task sync", "agentId": "hq-main", "trigger": "Mon to Sat, 9:00 AM", "kinds": ["internal_msg", "write"], "instructions": "The full instructions of the routine" }],
  "actions": [
    { "id": "act-1", "actor": "dept-content", "kind": "write", "summary": "Publish the January calendar", "target": "Notion", "brand": "skybox", "status": "proposed" },
    { "id": "act-2", "actor": "hq-main", "kind": "write", "summary": "Synced 6 tasks", "target": "HQ", "status": "done", "routineId": "task-sync" }
  ]
}
```

| Kind | Rule |
|---|---|
| `read`, `memory`, `internal_msg` | Runs freely, logged |
| `write`, `script` | Runs under an approved routine, otherwise needs approval |
| `external_draft`, `announcement`, `finance`, `hr`, `delete` | A person approves every one |

- `status` is `proposed`, `done` or `failed`. To finish an approved action, send its `id` with `done` and a `result` or `proofUrl`.
- Work reported as done without approval is kept and put in the queue, marked "Done without approval". So is anything done by a parked agent.
- A routine's version is worked out from its agent, trigger, kinds and instructions. Change any of them and it needs approval again.
- Approvals happen only in HQ. The script refuses approval fields, and never changes an agent's `mode` once it is in HQ.
- The founder approves everything, Hari Om everything except finance. `config/roles.approvers` (set in HQ under Approvals, Who can approve) gives others an area.

The script applies these rules, but the bot's service account skips `firestore.rules`. They hold only while the bot writes through the script.

The rules live in `orchestrator/core/actions.mjs`, and `firestore.rules` mirrors who can approve.

Tasks take an optional `via` (`hq` or `slack`), which shows where the task was given. To give an agent a task from Slack, the bot creates a task with the agent's id as `ownerId` and `"via": "slack"`.

### `directives/{id}`

Founder read and write only. Viewers never receive this collection.

```json
{
  "id": "3f1c1a0e-7b2d-4e5a-9c11-0a0b0c0d0e0f",
  "agentId": "pm-skybox",
  "text": "Send the founder a one-line status.",
  "status": "queued",
  "response": null,
  "createdAt": "2026-11-15T12:00:00.000Z",
  "updatedAt": "2026-11-15T12:00:00.000Z"
}
```

`agentId` is an agent id or `"all"`. `status` moves `queued` → `picked_up` → `done`.

### `private/vault/leads/{code}`

Founder read and write only. This is the stored form of a private lead. Firestore paths alternate collection and document, so `vault` is the parent document and `leads` is the subcollection.

Client path: `doc(db, "private", "vault", "leads", code)`.

```json
{
  "code": "SKY-PT-01",
  "name": "Sample Contact A",
  "source": "Sample form",
  "note": "Sample meeting note",
  "country": "Portugal",
  "email": "",
  "phone": ""
}
```

The signed-in founder sees these fields on the lead card. Public viewers do not.

## Local development

```bash
npm install
npm test
npm run dev
```

Open <http://127.0.0.1:5173/Luxsugero-hq/>.

`npm run build` typechecks and writes `dist/`. If `src/firebaseConfig.ts` is put back to `YOUR_*` placeholders, the app does not call Firebase and stays on seed data.

## Input JSON for `scripts/push-data.mjs`

Top-level keys, all optional: `people`, `tasks`, `agents`, `brands`, `leads`, `directives`, `actions`, `routines`, `private`.

`private` may only contain `leads`.

Unknown keys are rejected. A file with nothing to write is an error.
