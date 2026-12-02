# Meeting Notes Butler （会议纪要管家）

A Rovo agent that turns Confluence meeting notes into tracked Jira work.

**Codegeist 2026** — Category: **Apps for Business Teams** · Bonus track: **Best Agents**
Submissions close **Dec 22, 2026 12:00 PM PT (= Dec 23, 2026 04:00 CST)**.

## What it does

1. You ask the agent (in Rovo chat, Jira or Confluence) to process a Confluence meeting-notes page.
2. It reads the page and extracts decisions, action items, owners and due dates.
3. It creates **one Jira issue per action item** (owner, due date, link back to the meeting page) — or updates an existing issue instead of duplicating it.
4. It posts a **summary comment back on the Confluence page** with links to the created issues.
5. It can list **stale action items** (past due, or untouched for 7+ days) and draft a follow-up message.

The agent's intelligence runs on **Rovo (Atlassian's own AI)** — no external LLM calls, no external API keys, no Forge LLM credits needed.

## How it is built

```
Rovo chat ──> rovo:agent "Meeting Notes Butler" (resource/agent-prompt/prompts/agent-prompt.md)
                ├─ skill: extract-action-items (skills/extract-action-items/SKILL.md)
                └─ actions (src/index.js, Forge functions via @forge/api):
                     fetch-meeting-page      GET    Confluence REST API
                     search-jira-issues      GET    Jira JQL search (dedupe + stale check)
                     create-jira-issue       CREATE Jira issue (owner, due date, labels)
                     update-jira-issue       UPDATE existing issue
                     post-confluence-comment CREATE summary comment on the page
```

- Created issues carry the labels `meeting-butler` and `mtg-<contentId>`, so the agent can find them again later.
- Action returns are capped (page text truncated at 30,000 chars) to stay under Rovo's 5 MB action limit.

## File map

| File | What it is |
| --- | --- |
| `manifest.yml` | App definition: `rovo:agent` + `rovo:skill` + 5 `action` modules, `app.rovo` metadata, 6 OAuth scopes |
| `src/index.js` | The 5 action handlers + helpers (storage-HTML → text, text → Jira ADF) |
| `resource/agent-prompt/prompts/agent-prompt.md` | The agent's role, rules and output format |
| `skills/extract-action-items/SKILL.md` | The step-by-step playbook the agent follows |
| `scripts/validate-manifest.mjs` | Offline validation (official @forge/manifest schema + cross-reference checks) |
| `demo/sample-meeting-notes.md` | Sample meeting page to paste into Confluence for testing/recording |
| `demo/test-script.md` | Exact test steps and chat prompts for the demo video |

## Prerequisites

- **Atlassian account + free Cloud Developer License** — sign up at <https://developer.atlassian.com/cloud/> (the account owner creates this; the app is deployed under it).
- **Devpost account** — join at <https://codegeist2026.devpost.com/> (for the submission).
- Node.js 22.23.4+ and Forge CLI 16 (`npx @forge/cli` works; no global install needed).

## Deploy and test

```bash
cd repo
npm install

# Log in with the Atlassian developer account (browser login or API token)
npx @forge/cli login

# Register the app — this replaces the placeholder app.id in manifest.yml
npx @forge/cli register

# Deploy to the development environment
npx @forge/cli deploy

# Install in BOTH products on the developer site (the agent reads Confluence
# pages and writes Jira issues, so it needs both)
npx @forge/cli install --product jira --site <your-site>.atlassian.net
npx @forge/cli install --product confluence --site <your-site>.atlassian.net
```

Then, on the developer site:

1. Create a Jira project (e.g. key `APOLLO`) and a Confluence space.
2. Paste `demo/sample-meeting-notes.md` into a Confluence page (use the sample content as-is).
3. Open Rovo chat (the **Chat** button, top navigation) and pick **Meeting Notes Butler**.
4. Follow `demo/test-script.md`: process the page, confirm the extracted items, check the created Jira issues and the summary comment, then ask for overdue items.
5. Run the offline checks any time (no login needed):
   ```bash
   node --check src/index.js
   node scripts/validate-manifest.mjs
   ```

> **Note:** `forge lint` requires a login in CLI 16, so the offline
> `scripts/validate-manifest.mjs` is the check to run before you have
> credentials. It validates the manifest against the official
> `@forge/manifest` schema, checks every scope exists, and verifies all
> cross-references (agent → actions/skills, skill → tools, handlers →
> exports, resource paths, length limits).

## Demo video shot list (under 5 minutes, public YouTube)

| Time | Shot |
| --- | --- |
| 0:00–0:20 | Title card + the problem: decisions made in meetings die in Confluence pages. |
| 0:20–0:50 | The sample meeting page in Confluence (Apollo Weekly Sync, decisions + action items). |
| 0:50–1:20 | Rovo chat: "Process the meeting notes on this page" (paste the page link). |
| 1:20–2:00 | The agent's extracted table (action item, owner, due date); confirm. |
| 2:00–2:40 | Jira board: the new issues appear with owners and due dates. |
| 2:40–3:10 | The summary comment on the Confluence page, with issue links. |
| 3:10–3:50 | Stale nudge: "What action items are overdue?" — list + drafted follow-up. |
| 3:50–4:20 | Quick look at the build: manifest, agent prompt, skill, action code. |
| 4:20–4:40 | Wrap-up: Business Teams category + Best Agents bonus. |
| 4:40–5:00 | End card: installation link + Devpost project link. |

## Submission checklist (Devpost)

- [ ] Public GitHub repo with this code + MIT LICENSE (already in the repo).
- [ ] Installation link (from `forge install` / the app listing).
- [ ] Demo video under 5 minutes, public on YouTube.
- [ ] Category: **Apps for Business Teams**; bonus: **Best Agents**.
- [ ] Project description: what it does, how it uses team context (Confluence + Jira), why it is a Rovo agent.
- [ ] Submit before **Dec 22, 2026 12:00 PM PT**.

## Known risks and open questions

1. **Rovo on a free developer site is unconfirmed.** Atlassian's docs do not state clearly whether Rovo agents work on a free Cloud Developer License site or need a paid plan. Test this first after login: if the agent does not appear in Rovo chat, check the site's Rovo availability (Admin → Rovo) and, if needed, try a trial Confluence/Jira plan. **Fallback if Rovo is unavailable:** the same five actions can be exposed through a Confluence content action / Jira issue panel and a scheduled trigger — the core value (notes → tracked issues) survives without the chat agent, but the Best Agents bonus would be lost.
2. **Automation-triggered agents cannot call CREATE/UPDATE actions.** This app is designed for chat (user-invoked), where that restriction does not apply. Do not demo it via an Automation rule.
3. **App ID placeholder.** `manifest.yml` carries `ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000` until `forge register` runs with the real account.
4. **Assignee lookup needs email addresses.** The agent resolves owners by email through Jira user search; owners named without an email become unassigned issues with a note.
5. **Page text cap.** Very long meeting pages are truncated at 30,000 characters by `fetch-meeting-page`; the agent says so when it happens.
