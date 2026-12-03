/**
 * Meeting Notes Butler — Forge action functions.
 *
 * Five actions back the Rovo agent:
 *   fetchMeetingPage      GET    read a Confluence meeting-notes page
 *   searchJiraIssues      GET    find existing issues (dedupe + stale check)
 *   createJiraIssue       CREATE one Jira Task per action item
 *   updateJiraIssue       UPDATE an existing issue
 *   postConfluenceComment CREATE post the summary back to the Confluence page
 *
 * Every handler returns { success: true, ... } on success or
 * { success: false, error, hint } on an expected failure, so the agent can
 * recover (for example by asking the user for the right Jira project key)
 * instead of failing the whole conversation.
 */

import api, { route } from '@forge/api';

const MAX_PAGE_TEXT_CHARS = 30000;
const MAX_SEARCH_RESULTS = 50;

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

/**
 * Convert Confluence storage-format HTML into readable plain text.
 * Keeps headings, list items and table cells on their own lines.
 */
export function storageToText(html) {
  if (!html) return '';
  let text = html;
  // Drop Confluence macros and their bodies (they render as widgets, not text).
  text = text.replace(/<ac:[^>]*>[\s\S]*?<\/ac:[^>]*>/g, ' ');
  text = text.replace(/<ac:[^>]*\/>/g, ' ');
  // Structural tags become line breaks.
  text = text.replace(/<\/(p|div|h[1-6]|li|tr|table|section|ul|ol)>/gi, '\n');
  text = text.replace(/<(br|hr)[^>]*\/?>/gi, '\n');
  text = text.replace(/<\/td>/gi, ' | ');
  text = text.replace(/<\/th>/gi, ' | ');
  // Strip everything else that looks like a tag.
  text = text.replace(/<[^>]+>/g, '');
  // Decode the common entities.
  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  // Collapse blank lines and trailing space.
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/** Escape text for safe use inside Confluence storage-format HTML. */
export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Plain text -> Atlassian Document Format (ADF) used by Jira descriptions.
 * Blank lines split paragraphs; lines starting with "- " become bullets.
 */
export function textToAdf(text) {
  const blocks = [];
  const lines = String(text || '').split('\n');
  let bullets = [];
  const flushBullets = () => {
    if (bullets.length === 0) return;
    blocks.push({
      type: 'bulletList',
      content: bullets.map((item) => ({
        type: 'listItem',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: item }] },
        ],
      })),
    });
    bullets = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('- ')) {
      bullets.push(trimmed.slice(2).trim());
    } else if (trimmed === '') {
      flushBullets();
    } else {
      flushBullets();
      blocks.push({
        type: 'paragraph',
        content: [{ type: 'text', text: trimmed }],
      });
    }
  }
  flushBullets();
  if (blocks.length === 0) {
    blocks.push({
      type: 'paragraph',
      content: [{ type: 'text', text: '' }],
    });
  }
  return { type: 'doc', version: 1, content: blocks };
}

/**
 * Call the Confluence REST API as the app (asApp).
 * NOTE: Confluence calls deliberately use asApp, NOT asUser. asUser was
 * tried in v2.2.0/v2.3.0: consent was granted repeatedly ("1 user has
 * consented", system messages confirming auth), yet every Confluence call
 * still returned 401 — the user token will not bind to Confluence calls
 * for this app, while Jira asUser calls work fine (searchJiraIssues
 * proven live 2026-12-02 21:17 CST). The app's own identity with the
 * granted read:confluence-content.all / write:confluence-content scopes
 * can read pages and post comments without user consent; this is also
 * the pattern Atlassian's own Confluence Q&A agent tutorial uses.
 * Jira calls stay asUser (see jiraRequest) because that path is proven.
 * `path` must be a value built with the `route` tagged template AT THE CALL
 * SITE (for example route`/wiki/rest/api/content/${contentId}`). Never build
 * the whole path as a plain string and pass it as route`${path}` — the route
 * tag treats a single interpolated string as untrusted data and throws
 * "Disallowing path manipulation attempt" on its slashes and "?".
 * Query values interpolated into a route template are percent-encoded by
 * route itself, so pass them raw.
 */
async function confluenceRequest(path, options = {}) {
  const response = await api.asApp().requestConfluence(path, options);
  const body = await response.text();
  let data = null;
  try {
    data = body ? JSON.parse(body) : null;
  } catch {
    data = { raw: body };
  }
  if (!response.ok) {
    // A 401 here means the call was not authorized. Surface the API's own
    // message (e.g. "scope does not match") together with the
    // NEEDS_AUTHENTICATION_ERR name, so the real reason shows up in logs
    // and Rovo can offer the "Allow access" consent button when it is a
    // user-consent case.
    if (response.status === 401) {
      const detail = (data && data.message) || 'Unauthorized';
      const authError = new Error(
        `User consent required for the app to access Confluence as the user. (API said: ${detail})`
      );
      authError.name = 'NEEDS_AUTHENTICATION_ERR';
      throw authError;
    }
    const message =
      (data && data.message) || `Confluence request failed (${response.status})`;
    throw new Error(message);
  }
  return data;
}

/**
 * Call the Jira REST API on the interacting user's behalf. Same asUser rule
 * as confluenceRequest: the agent acts for the user, and the app's own
 * identity cannot create issues in the user's projects. `path` must be
 * built with the `route` tagged template at the call site.
 */
async function jiraRequest(path, options = {}) {
  const response = await api.asUser().requestJira(path, options);
  const body = await response.text();
  let data = null;
  try {
    data = body ? JSON.parse(body) : null;
  } catch {
    data = { raw: body };
  }
  if (!response.ok) {
    if (response.status === 401) {
      const authError = new Error(
        'User consent required for the app to access Jira as the user.'
      );
      authError.name = 'NEEDS_AUTHENTICATION_ERR';
      throw authError;
    }
    const message =
      (data && (data.errorMessages || []).join('; ')) ||
      (data && data.message) ||
      `Jira request failed (${response.status})`;
    throw new Error(message);
  }
  return data;
}

/** Resolve a user's email to a Jira accountId. Returns null when not found. */
async function findAccountIdByEmail(email) {
  if (!email) return null;
  const users = await jiraRequest(
    route`/rest/api/3/user/search?query=${email}`
  );
  const exact = (users || []).find(
    (u) => u.emailAddress && u.emailAddress.toLowerCase() === email.toLowerCase()
  );
  const found = exact || (users && users[0]);
  return found ? found.accountId : null;
}

/**
 * Build a failure result — EXCEPT for NEEDS_AUTHENTICATION_ERR, which must
 * be re-thrown, never swallowed. When a first asUser call needs the user's
 * consent, the Forge runtime throws NEEDS_AUTHENTICATION_ERR; only a thrown
 * error makes Rovo show the user an "Allow access" button. If we catch it
 * and return { success: false }, the call looks like an ordinary failure,
 * the consent prompt never appears, and the agent stays stuck on
 * "Authentication Required" forever.
 */
function failure(error, hint) {
  if (error && error.name === 'NEEDS_AUTHENTICATION_ERR') throw error;
  return {
    success: false,
    error: error && error.message ? error.message : String(error),
    hint,
  };
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/**
 * Fetch a Confluence meeting-notes page and return its title and text.
 * payload: { contentId }
 * Uses the Confluence REST API v2 (GET /wiki/api/v2/pages/{id}) with the
 * read:page:confluence scope. The v1 content endpoint
 * (/wiki/rest/api/content/{id}) returned 401 for this app on both asApp
 * and asUser despite the read:confluence-content.all scope, on every
 * deployment from v2.0.0 to v2.5.0 — v2 is the current API and its scope
 * is the documented one for page reads.
 */
export async function fetchMeetingPage(payload) {
  try {
    const { contentId } = payload || {};
    if (!contentId) {
      return failure(new Error('contentId is required'), 'Ask the user for the Confluence page link or ID.');
    }
    const page = await confluenceRequest(
      route`/wiki/api/v2/pages/${contentId}?body-format=storage`
    );
    const storage =
      page.body && page.body.storage ? page.body.storage.value : '';
    let text = storageToText(storage);
    let truncated = false;
    if (text.length > MAX_PAGE_TEXT_CHARS) {
      text = text.slice(0, MAX_PAGE_TEXT_CHARS);
      truncated = true;
    }
    const links = page._links || {};
    const url = links.base && links.webui
      ? links.base + links.webui
      : links.webui || null;
    return {
      success: true,
      contentId: String(page.id),
      title: page.title,
      spaceId: page.spaceId || null,
      spaceKey: null,
      version: page.version ? page.version.number : null,
      url,
      text,
      truncated,
      hint: truncated
        ? 'The page text was cut at 30000 characters; work with what is shown and say so if anything is missing.'
        : undefined,
    };
  } catch (error) {
    return failure(
      error,
      'The page may not exist, or the app may not have access to it. Ask the user to check the link.'
    );
  }
}

/**
 * Search Jira issues with JQL.
 * payload: { jql, maxResults? }
 * NOTE: the old GET /rest/api/3/search endpoint was REMOVED by Atlassian
 * (410 Gone, CHANGE-2046). Use POST /rest/api/3/search/jql with a JSON
 * body: { jql, fields: [...], maxResults }. fields defaults to id only,
 * so always pass the list. The response has no `total` — use the number
 * of issues returned. jql must be bounded (at least one filter clause).
 */
export async function searchJiraIssues(payload) {
  try {
    const { jql } = payload || {};
    if (!jql) {
      return failure(new Error('jql is required'), 'Provide a JQL query.');
    }
    const maxResults = Math.min(
      Number(payload.maxResults) || 20,
      MAX_SEARCH_RESULTS
    );
    // Log the exact query and result count: the Forge console records
    // neither inputs nor outputs, so without this a wrong JQL that
    // returns zero rows is invisible (2026-12-03: the stale check
    // returned nothing for an overdue issue and the cause could not be
    // traced from the console).
    console.log('searchJiraIssues jql:', jql);
    const data = await jiraRequest(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jql,
        fields: ['summary', 'status', 'assignee', 'duedate', 'updated', 'labels'],
        maxResults,
      }),
    });
    const issues = (data.issues || []).map((issue) => ({
      key: issue.key,
      summary: issue.fields.summary,
      status: issue.fields.status ? issue.fields.status.name : null,
      assignee:
        issue.fields.assignee ? issue.fields.assignee.displayName : null,
      dueDate: issue.fields.duedate || null,
      updated: issue.fields.updated || null,
      labels: issue.fields.labels || [],
      // Jira returns each issue's self URL on the real site; derive the
      // browse URL from it (never hardcode a site host).
      url: issue.self
        ? `${issue.self.replace(/\/rest\/api\/3\/issue\/.*$/, '')}/browse/${issue.key}`
        : null,
    }));
    console.log('searchJiraIssues results:', issues.length);
    return { success: true, total: issues.length, issues };
  } catch (error) {
    return failure(
      error,
      'Check the JQL syntax. A safe example is: labels = meeting-butler AND status != Done'
    );
  }
}

/**
 * Create one Jira Task for an action item.
 * payload: { projectKey, summary, description, assigneeEmail?, dueDate?,
 *            meetingPageId, meetingPageTitle, meetingPageUrl? }
 */
export async function createJiraIssue(payload) {
  try {
    const {
      projectKey,
      summary,
      description,
      assigneeEmail,
      dueDate,
      meetingPageId,
      meetingPageTitle,
      meetingPageUrl,
    } = payload || {};
    if (!projectKey || !summary || !description || !meetingPageId || !meetingPageTitle) {
      return failure(
        new Error('projectKey, summary, description, meetingPageId and meetingPageTitle are required'),
        'Ask the user for the missing details, especially the Jira project key.'
      );
    }

    let assignee = null;
    if (assigneeEmail) {
      const accountId = await findAccountIdByEmail(assigneeEmail);
      if (accountId) {
        assignee = { accountId };
      }
    }

    const sourceLines = [
      `Source meeting: ${meetingPageTitle}`,
      meetingPageUrl ? `Meeting page: ${meetingPageUrl}` : null,
      'Created by Meeting Notes Butler from the meeting notes.',
    ]
      .filter(Boolean)
      .join('\n');
    const fullDescription = `${description}\n\n---\n${sourceLines}`;

    const fields = {
      project: { key: projectKey },
      issuetype: { name: 'Task' },
      summary,
      description: textToAdf(fullDescription),
      labels: ['meeting-butler', `mtg-${meetingPageId}`],
    };
    if (assignee) fields.assignee = assignee;
    if (dueDate) fields.duedate = dueDate;

    const created = await jiraRequest(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
    return {
      success: true,
      issueKey: created.key,
      issueId: created.id,
      url: created.self
        ? `${created.self.replace(/\/rest\/api\/3\/issue\/.*$/, '')}/browse/${created.key}`
        : null,
      assigneeResolved: Boolean(assignee),
      assigneeNote: assignee
        ? undefined
        : assigneeEmail
          ? `No Jira user matched ${assigneeEmail}; the issue was created unassigned.`
          : undefined,
    };
  } catch (error) {
    return failure(
      error,
      'Common causes: the project key does not exist, the issue type Task is not available in that project, or the app lacks write access. Ask the user to confirm the project key.'
    );
  }
}

/**
 * Update an existing Jira issue.
 * payload: { issueKey, summary?, description?, assigneeEmail?, dueDate? }
 */
export async function updateJiraIssue(payload) {
  try {
    const { issueKey, summary, description, assigneeEmail, dueDate } = payload || {};
    if (!issueKey) {
      return failure(new Error('issueKey is required'), 'Provide the issue key, for example APOLLO-12.');
    }
    const fields = {};
    if (summary) fields.summary = summary;
    if (description) fields.description = textToAdf(description);
    if (dueDate) fields.duedate = dueDate;
    if (assigneeEmail) {
      const accountId = await findAccountIdByEmail(assigneeEmail);
      if (accountId) fields.assignee = { accountId };
    }
    if (Object.keys(fields).length === 0) {
      return failure(
        new Error('Nothing to update'),
        'Provide at least one of summary, description, assigneeEmail or dueDate.'
      );
    }
    await jiraRequest(route`/rest/api/3/issue/${issueKey}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
    return { success: true, issueKey, updatedFields: Object.keys(fields) };
  } catch (error) {
    return failure(error, 'Check that the issue key exists and the app has write access to the project.');
  }
}

/**
 * Post a summary comment on a Confluence page.
 * payload: { contentId, body } — body is Confluence storage-format HTML.
 * Uses the Confluence REST API v2 (POST /wiki/api/v2/footer-comments)
 * with the write:comment:confluence scope. The v1 comment endpoint
 * (/wiki/rest/api/content/{id}/child/comment) failed with 403
 * "Unauthorized; scope does not match" even with write:confluence-content
 * granted — the v2 API requires granular scopes; the classic
 * *:confluence-content.all scopes only authorize the legacy v1 API.
 * Body: { pageId, body: { representation: 'storage', value } }.
 */
export async function postConfluenceComment(payload) {
  try {
    const { contentId, body } = payload || {};
    if (!contentId || !body) {
      return failure(
        new Error('contentId and body are required'),
        'Provide the page ID and the comment text.'
      );
    }
    const comment = await confluenceRequest(route`/wiki/api/v2/footer-comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pageId: String(contentId),
        body: { representation: 'storage', value: body },
      }),
    });
    return {
      success: true,
      commentId: comment.id,
      url:
        comment._links && comment._links.base && comment._links.webui
          ? comment._links.base + comment._links.webui
          : null,
    };
  } catch (error) {
    return failure(
      error,
      'Check that the page exists and the app has permission to comment on it.'
    );
  }
}
