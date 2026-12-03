---
name: extract-action-items
description: Turn a Confluence meeting-notes page into tracked Jira work. Fetch the page, extract decisions, action items, owners and due dates, check for existing issues, create one Jira issue per action item, and post a summary comment back on the page. Use it whenever a user asks to process meeting notes, create tasks from a meeting, or follow up on what was agreed.
allowed-tools: fetch-meeting-page search-jira-issues create-jira-issue update-jira-issue post-confluence-comment
metadata:
  version: "1.0"
  owner: meeting-notes-butler
---

# Extract action items from meeting notes

Turn one Confluence meeting-notes page into Jira issues and a summary comment. Follow the steps in order. Never skip the duplicate check (step 3).

## Step 1 — Fetch the page

Call `fetch-meeting-page` with the page's content ID (the number in its URL).
If the call fails, tell the user the page could not be read and ask them to check the link. Do not proceed on a guessed page.

## Step 2 — Extract decisions and action items

Read the page text and pull out:

- **Decisions**: things the meeting agreed on, one line each.
- **Action items**: things someone has to do. Each one needs:
  - `summary` — a short task title (under 80 characters, imperative, e.g. "Draft the launch announcement").
  - `owner` — the person's name and, when the notes give it, their email address.
  - `dueDate` — in YYYY-MM-DD form. Resolve relative dates ("next Friday", "by end of next week") against today's date and state the date you used.
  - `description` — one or two sentences of context, including the decision behind the task when there is one.

Rules for extraction:

- Only use what is actually in the notes. Never invent an owner, a date or a task.
- A line that only states a fact or a decision is not an action item.
- If the same task appears twice on the page, keep one copy.
- If an item has no owner, keep it and mark it "no owner". If it has no date, keep it and mark it "no due date".
- If the page contains no action items at all, say so and stop. Do not create anything.

## Step 3 — Check for duplicates

Before creating anything, call `search-jira-issues` with:

```
labels = meeting-butler AND labels = mtg-<contentId>
```

where `<contentId>` is the page's content ID. This finds issues already created from this page.

- If an existing issue matches an extracted action item (same task, same owner), do **not** create a duplicate. Call `update-jira-issue` instead when the notes changed its summary, owner or due date.
- If an existing issue is already Done, leave it alone and note it as already completed.

## Step 4 — Confirm with the user

Show the user the extracted list as a table (action item, owner, due date) and ask them to confirm before creating issues. Skip this confirmation only when the user already said to create them ("just do it", "create them all").

If the user has not told you which Jira project to use, ask for the project key now. Never guess a project.

## Step 5 — Create one Jira issue per action item

For each confirmed action item, call `create-jira-issue` with:

- `projectKey` — the key the user gave.
- `summary`, `description` — from step 2.
- `assigneeEmail` — only when the notes give an email. If the action returns `assigneeResolved: false`, tell the user the issue was created unassigned because no Jira user matched that email.
- `dueDate` — only when the notes give a date.
- `meetingPageId`, `meetingPageTitle`, `meetingPageUrl` — from step 1.

If a creation fails, report which item failed and why, and continue with the rest. Do not retry the same item more than once.

## Step 6 — Post the summary comment

Call `post-confluence-comment` on the meeting page with a short summary in Confluence storage format:

```html
<p><strong>Meeting Notes Butler</strong> turned this meeting into tracked work:</p>
<ul>
  <li><a href="https://site.atlassian.net/browse/KEY">KEY</a> — summary (Owner, due YYYY-MM-DD)</li>
  <!-- one <li> per created or updated issue -->
</ul>
<p>Decisions: (one line per decision, or "none recorded")</p>
<p>Items with no owner or no due date are listed in the chat reply.</p>
```

Use the real issue keys and URLs returned by step 5. Keep the comment under 2,000 characters.

## Step 7 — Report back

Answer in the format given in the agent prompt: meeting title and link, decisions, a table of created issues with links, duplicates skipped, and items needing attention (no owner / no due date).

## Stale / overdue check

When the user asks what is overdue or untouched, run TWO separate searches — never one combined query. Joining the two conditions with AND in a single query hides issues that were updated recently even though they are overdue.

Use EXPLICIT DATES as literals — never now() or startOfDay(). Those JQL functions evaluate to a stale date on some sites (verified on the demo site 2026-12-03: duedate < now() matched nothing newer than 2026-10-08). Resolve "today" and "7 days ago" against the current date and write them as YYYY-MM-DD literals. For example, if today is 2026-12-03:

Search 1 — overdue:
```
labels = meeting-butler AND status != Done AND duedate < 2026-12-03
```
Search 2 — untouched for 7 days or more (and not already caught by search 1):
```
labels = meeting-butler AND status != Done AND updated < 2026-11-26 AND duedate >= 2026-12-03
```
Merge the results, remove duplicates by issue key, and report each with owner, due date and days overdue or days since last update, then draft a short follow-up message. Write the follow-up in the user's language with the issue key, summary, owner and due date — do not paste raw field values such as the Jira status name into it.

## Edge cases

- **Owner named but no email**: create the issue unassigned, tell the user the owner's name so they can assign it.
- **Owner is a team, not a person** (e.g. "Design team"): create the issue unassigned and note the team name.
- **Date is vague** ("soon", "ASAP"): leave the due date empty and note the wording.
- **Page is very long**: the fetch truncates at 30,000 characters. Work with what is shown and say so if the end of the page is missing.
- **The user asks for a different project or different owners mid-way**: use their latest instruction and re-confirm the list before creating.
