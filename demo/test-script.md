# Test script — Meeting Notes Butler

Use this on the Atlassian developer site after the app is installed in both
Jira and Confluence. It is also the script for the demo video.

## Setup (once)

1. Create a Jira project with key `APOLLO` (any template with the Task issue type).
2. In Confluence, create a page titled **Apollo Weekly Sync — 2 December 2026** and paste in the content of `demo/sample-meeting-notes.md` (headings, decisions, action-items table).
3. Make sure the three sample people exist as users on the site (or adjust the emails in the sample to real users). If an email has no matching Jira user, the issue is created unassigned and the agent says so — that is expected behaviour, not a bug.

## Test 1 — Process the meeting page

1. Open Rovo chat and pick **Meeting Notes Butler**.
2. Paste the Confluence page link and send: `Process the meeting notes on this page`
3. **Expected:** the agent shows a table (4 action items, owners, due dates) and asks for confirmation, plus the Jira project key if it does not know it.
4. Reply with the project key `APOLLO` and confirm.
5. **Expected:** 4 Jira issues appear in APOLLO with labels `meeting-butler` and `mtg-<pageId>`, owners and due dates set; a summary comment appears on the Confluence page with issue links.

## Test 2 — No duplicates

1. Ask the agent to process the same page again and confirm.
2. **Expected:** the agent finds the existing issues, updates nothing, and reports "already created" instead of creating 4 more issues.

## Test 3 — Stale nudge

1. In Jira, set one created issue's due date to yesterday (or leave it and wait — the sample dates are in December 2026).
2. Ask: `What action items are overdue from our meetings?`
3. **Expected:** the agent lists the overdue issue(s) with owner and due date, and drafts a short follow-up message.

## Test 4 — Missing owner / missing date

1. Ask the agent about the "Confirm the app store screenshots with Legal" item (owner named, no email) — it should be created unassigned with a note.
2. If a task has no date in the notes, the issue should have no due date and the agent should say so.
