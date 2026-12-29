# Luxsugero HQ for Slack

This app lets the team give tasks from Slack, and start, finish or flag them from a direct message. HQ stays the only task board. It runs as a small program (a "Worker") on Cloudflare's free plan.

**Keys go only into Cloudflare.** Never put a key in chat, email or this repo. This repo is public.

## Set it up

Do these in order. The code must be merged into the `main` branch first.

### 1. Cloudflare

1. Create a free Cloudflare account.
2. Add a new Worker by connecting this GitHub repo. Name it `luxsugero-hq-slack`.
3. Use these settings:
   - Production branch: `main`
   - Root directory: `slack-app`
   - Deploy command: `npx wrangler@4 deploy`
   - Preview builds: off
4. Deploy. Then copy the Worker's web address. It starts with `https://`.

It is normal that nothing works yet. The secrets come in step 4.

### 2. The Slack app

1. Open `manifest.json` in this folder and copy all of it.
2. On Slack's website for app makers (api.slack.com/apps), create a new app from a manifest. Choose your workspace and paste the text.
3. In the pasted text, replace `https://YOUR-WORKER-ADDRESS` with your Worker's address. It appears twice. Keep `/slack/command` and `/slack/interact` at the end. Change only the pasted copy, not the file in this repo.
4. Create the app, then install it to the workspace.

### 3. The Google key

The app needs its own key to read and write HQ.

1. Open Google Cloud for the same project that HQ's Firebase uses.
2. Create a new service account, only for this app.
3. Give it one role: **Cloud Datastore User**. Nothing else.
4. Create a key for it in JSON form. A file is downloaded.

### 4. The four secrets

In Cloudflare, open the Worker's settings and add these four. Choose the **Secret** type for each, and type each name exactly.

| Name | What to paste | Where it comes from |
|---|---|---|
| `SLACK_SIGNING_SECRET` | The signing secret | Your Slack app's basic information page |
| `SLACK_BOT_TOKEN` | The bot token, which starts with `xoxb-` | Your Slack app, on the page about permissions, after installing |
| `GOOGLE_KEY` | Everything inside the key file | The file from step 3 |
| `SLACK_TEAM` | The list of people | You write it, as shown below |

Save, and deploy the change if Cloudflare asks. Then delete the downloaded key file, and empty the Recycle Bin.

`SLACK_TEAM` says who may use the app, and which HQ person each one is. It looks like this. The IDs here are made up, so put in your own:

```json
{
  "team": "T-YOUR-WORKSPACE",
  "people": {
    "U-PERSON-1": { "id": "hari-om", "name": "Hari Om" },
    "U-PERSON-2": { "id": "their-hq-id", "name": "Their Name" }
  }
}
```

- `team` is your Slack workspace ID. It starts with `T`. You can see it in the web address when you open Slack in a browser.
- Each line under `people` starts with that person's Slack member ID. See "Add a person" below.
- `id` is the name HQ uses for the person, such as `hari-om`. Copy it from "HQ ids" below.
- `name` is what people see in messages.

Cloudflare does not show a secret again after you save it. Keep your own copy of the `SLACK_TEAM` text on your computer, outside this repo.

#### HQ ids

HQ's list of people is `TEAM` in `src/lib/team.ts`. An id is in small letters, with a hyphen instead of a space. It must match exactly. `/health` does not notice a wrong id, but that person's tasks then go to nobody HQ knows.

| HQ id | Person |
|---|---|
| `abhay` | Abhay |
| `hari-om` | Hari Om |
| `shrishti` | Shrishti |
| `mayank` | Mayank |
| `intikhab` | Intikhab |
| `gaurav` | Gaurav |

`abhay`, `hari-om` and `shrishti` must be written exactly like this, or they lose the right to give tasks to others. Abhay's id is `abhay`, not `founder`.

### 5. Check it

Open your Worker's address with `/health` at the end. You want to see:

```json
{"ok":true,"missing":[]}
```

If a name is listed under `missing`, that secret is not there or cannot be read. Its text may not be pasted in full. `SLACK_TEAM` is also listed when it has a typing mistake, such as a missing comma, curly quotes, or a person without an `id` or `name`. This page does not test whether the keys are the right ones. Step 6 does that.

### 6. Try one task

1. In Slack, type `/task` and fill in the form. Give the task to yourself.
2. In your message from the app, press Start. Then mark it done, with a link to the finished work.
3. Open HQ and check that the task is there and marked done.

## How it behaves

- `/task` opens a form. So does "Make this a task", in a message's menu.
- A task you give yourself is saved straight away. Abhay, Hari Om and Shrishti can also give tasks to others. Anyone else's task for another person goes to HQ as a request, and that person accepts it.
- Start, Done and I'm stuck work only for the person the task is with. Anyone else who presses them is told who has the task now, and nothing changes. Abhay, Hari Om and Shrishti can still change any task in HQ.
- When a task is finished in HQ, its Slack message shows that within a few minutes. A finished task that is reopened is sent to its owner again, with new buttons.
- Requests raised in HQ are sent to everyone tagged who is listed in `SLACK_TEAM`, except whoever raised it. The first to accept gets the task. Without a due date a request has no Accept button, so accept it in HQ. Requests from before you switched the app on are not sent.
- Tasks given in HQ are sent to their owner within a few minutes, if the owner is listed in `SLACK_TEAM`. Tasks that were already there when you switched the app on are not sent one by one.
- Each person listed in `SLACK_TEAM` who has open tasks gets a short list at 9:00 AM India time, Monday to Saturday.

## Add a person

1. In Slack, open their profile. Look in its menu for copying the member ID. It starts with `U` or `W`.
2. Keep your copy of the `SLACK_TEAM` text as it is, and edit a second copy.
3. Add a line under `people`. Put a comma between lines. Take the `id` from "HQ ids" above. Someone who is not in that list must be added to HQ first.
4. In Cloudflare, replace the whole `SLACK_TEAM` secret with the new text, and save.
5. Check `/health`. If it lists `SLACK_TEAM`, paste the previous text back at once. Until then the app stops for everyone.

Open tasks and requests given to them in HQ since you switched the app on arrive within about an hour. The app sends at most 5 such messages an hour, so a long list takes longer. Older tasks are not sent one by one.

To remove a person, delete their line and save it the same way.

## Switch it off

Do either one:

- In Slack, disable or remove the app.
- In Google Cloud, delete this app's key. It stops reading and writing HQ within an hour, when its current access runs out. Removing the service account's role, or disabling the account, is the other way.

The HQ bot keeps working, because it does not use this app or its key.

To switch it back on, undo what you did. If you reinstalled the Slack app or made a new Google key, you may need to replace `SLACK_BOT_TOKEN` or `GOOGLE_KEY` in Cloudflare.

## What it writes in HQ

- `tasks`: new tasks, and changes when a task is started or done.
- `inbox`: requests for another person, and their acceptance.
- `attachments`: the proof link when a task is done.
- `tasks/history`: who did what, including "stuck" notes.
- `slackTasks`: which messages were sent, so none goes twice.
- `slackState`: its own notes, such as where it last read up to. Notes about forms and morning lists are removed after 30 days.

Only this app uses `slackTasks` and `slackState`.

## If something does not work

1. **Check `/health`.** Anything listed under `missing` needs to be pasted again (step 4).
2. **Slack says "Ask Hari Om to add you to HQ in Slack."** That person is not in `SLACK_TEAM`. If everyone sees it, check the `team` ID.
3. **Slack shows an error when you use `/task` or press a button.** Check that both addresses in the Slack app match your Worker's address, and that the signing secret is right.
4. **It says HQ did not answer.** Check the `GOOGLE_KEY` secret, and that the service account has the Cloud Datastore User role in HQ's project.
5. **No messages arrive.** Check the bot token, and that the app is still installed. If only one person gets none, check their `id` against "HQ ids".
6. **Still stuck?** Look at the Worker's logs in Cloudflare. They show what failed and why, as a short code such as `invalid_auth` (the bot token is wrong) or `sign-in refused` (the Google key is wrong). They never show task titles, names or keys. Do not copy a key into chat when you ask for help.
