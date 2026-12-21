#!/usr/bin/env node
// Local stdio MCP server for Jira and Confluence Cloud.
// It talks straight to the Atlassian Cloud REST API with fetch, using the credentials in .env.
//
// stdout carries the MCP protocol: never write anything else to it.
// Every log line goes to stderr through log().

import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env next to this file, so the server works whatever folder the MCP client starts it from.
// "--site NAME" loads .env.NAME instead: one registered server per Atlassian site.
// quiet: true stops dotenv from printing its banner to stdout, which would break the protocol.
const siteArg = process.argv.indexOf("--site");
const siteName = siteArg === -1 ? "" : process.argv[siteArg + 1] || "";
if (siteArg !== -1 && !/^[a-z0-9][a-z0-9-]*$/i.test(siteName)) {
  console.error("[atlassian-local-mcp] --site needs a name made of letters, digits and dashes");
  process.exit(1);
}
const envPath = path.join(__dirname, siteName ? `.env.${siteName}` : ".env");
dotenv.config({ path: envPath, quiet: true });

function log(...args) {
  console.error("[atlassian-local-mcp]", ...args);
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

const config = {
  baseUrl: (process.env.ATLASSIAN_BASE_URL || "").trim().replace(/\/+$/, ""),
  authMode: (process.env.ATLASSIAN_AUTH_MODE || "token").trim().toLowerCase(),
  email: (process.env.ATLASSIAN_EMAIL || "").trim(),
  apiToken: (process.env.ATLASSIAN_API_TOKEN || "").trim(),
  cookie: (process.env.ATLASSIAN_COOKIE || "").trim(),
  userAgent: (process.env.USER_AGENT || "").trim() || DEFAULT_USER_AGENT,
  maxResponseChars: Number.parseInt(process.env.MAX_RESPONSE_CHARS || "200000", 10),
};

function validateConfig() {
  const problems = [];
  let origin = null;

  if (!config.baseUrl) {
    problems.push("ATLASSIAN_BASE_URL is not set");
  } else {
    try {
      const url = new URL(config.baseUrl);
      if (url.protocol !== "https:") problems.push("ATLASSIAN_BASE_URL must start with https://");
      origin = url.origin;
    } catch {
      problems.push(`ATLASSIAN_BASE_URL is not a valid URL: ${config.baseUrl}`);
    }
  }

  if (config.authMode === "token") {
    if (!config.email) problems.push("ATLASSIAN_EMAIL is not set (needed for ATLASSIAN_AUTH_MODE=token)");
    if (!config.apiToken) problems.push("ATLASSIAN_API_TOKEN is not set (needed for ATLASSIAN_AUTH_MODE=token)");
  } else if (config.authMode === "cookie") {
    if (!config.cookie) problems.push("ATLASSIAN_COOKIE is not set (needed for ATLASSIAN_AUTH_MODE=cookie)");
    if (/^cookie\s*:/i.test(config.cookie)) {
      // Tolerate a header pasted together with its name.
      config.cookie = config.cookie.replace(/^cookie\s*:\s*/i, "");
    }
  } else {
    problems.push(`ATLASSIAN_AUTH_MODE must be "token" or "cookie", got "${config.authMode}"`);
  }

  if (!Number.isFinite(config.maxResponseChars) || config.maxResponseChars < 0) {
    config.maxResponseChars = 200000;
  }

  if (problems.length) {
    for (const p of problems) log("config error:", p);
    log(`Fix ${envPath} (see .env.example) and restart the MCP client.`);
    process.exit(1);
  }

  config.origin = origin;
}

validateConfig();

function authHeaders() {
  if (config.authMode === "token") {
    const basic = Buffer.from(`${config.email}:${config.apiToken}`, "utf8").toString("base64");
    return { Authorization: `Basic ${basic}` };
  }
  return { Cookie: config.cookie };
}

// ---------------------------------------------------------------------------
// HTTP helper
// ---------------------------------------------------------------------------

class AtlassianError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "AtlassianError";
    this.status = status;
    this.body = body;
  }
}

// Turns a path into a full URL on the configured site.
// Absolute URLs are accepted only when they point at the same site, so credentials never leave it.
function resolveUrl(p) {
  if (typeof p !== "string" || !p.trim()) throw new Error("path is empty");
  const raw = p.trim();

  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw);
    if (url.origin !== config.origin) {
      throw new Error(`Refusing to send credentials to ${url.origin}: only ${config.origin} is allowed`);
    }
    return url.toString();
  }

  if (!raw.startsWith("/") || raw.startsWith("//")) {
    throw new Error(`path must start with a single "/", e.g. /rest/api/3/myself (got "${raw}")`);
  }

  const url = new URL(config.baseUrl + raw);
  if (url.origin !== config.origin) throw new Error(`path resolves outside ${config.origin}`);
  return url.toString();
}

// Pulls a readable message out of Jira's and Confluence's different error shapes.
function describeErrorBody(body) {
  if (body == null || body === "") return "";
  if (typeof body === "string") {
    const text = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  }

  const parts = [];
  if (Array.isArray(body.errorMessages)) parts.push(...body.errorMessages);
  if (body.errors && typeof body.errors === "object" && !Array.isArray(body.errors)) {
    for (const [field, msg] of Object.entries(body.errors)) parts.push(`${field}: ${msg}`);
  }
  if (Array.isArray(body.errors)) {
    // Confluence v2: { errors: [{ status, code, title, detail }] }
    for (const e of body.errors) {
      parts.push([e.title, e.detail, e.code].filter(Boolean).join(" - "));
    }
  }
  if (body.message) parts.push(body.message);
  if (body.data?.errors && Array.isArray(body.data.errors)) {
    for (const e of body.data.errors) parts.push(e.message?.translation || e.message?.key || JSON.stringify(e));
  }

  if (parts.length) return parts.filter(Boolean).join("; ");
  const json = JSON.stringify(body);
  return json.length > 500 ? `${json.slice(0, 500)}…` : json;
}

/**
 * Calls the Atlassian REST API.
 * @param {string} p        Path on the site, e.g. /rest/api/3/myself or /wiki/api/v2/pages/123
 * @param {object} options  { method, body, query, headers }
 *   body:  object (sent as JSON) or string (sent as is)
 *   query: object whose defined values become query-string parameters (arrays repeat the key)
 * @returns parsed JSON, the text body for non-JSON responses, or { ok, status } for empty responses
 * @throws AtlassianError with the HTTP status and Atlassian's error text
 */
async function atlassianFetch(p, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const url = new URL(resolveUrl(p));

  if (options.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value === undefined || value === null || value === "") continue;
      if (Array.isArray(value)) {
        for (const v of value) url.searchParams.append(key, String(v));
      } else {
        url.searchParams.set(key, String(value));
      }
    }
  }

  const headers = {
    ...authHeaders(),
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-Atlassian-Token": "no-check",
    // With an API token, Atlassian rejects POST requests that carry a browser User-Agent
    // ("403 XSRF check failed"), so the browser string is sent only in cookie mode.
    "User-Agent": config.authMode === "cookie" ? config.userAgent : "node",
    ...(options.headers || {}),
  };

  let body;
  if (options.body !== undefined && options.body !== null && method !== "GET" && method !== "HEAD") {
    body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }

  const started = Date.now();
  let res;
  try {
    res = await fetch(url, { method, headers, body, redirect: "manual" });
  } catch (err) {
    throw new AtlassianError(`Network error calling ${method} ${url.pathname}: ${err.cause?.message || err.message}`, 0, null);
  }
  log(`${method} ${url.pathname}${url.search ? "?…" : ""} -> ${res.status} (${Date.now() - started} ms)`);

  // A redirect here almost always means the session is gone and Atlassian sends us to the login page.
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location") || "";
    const hint = config.authMode === "cookie"
      ? " The session cookie has probably expired: copy a fresh one into ATLASSIAN_COOKIE."
      : "";
    throw new AtlassianError(`HTTP ${res.status} redirect to ${location || "(no location)"}.${hint}`, res.status, null);
  }

  const text = await res.text();
  const contentType = res.headers.get("content-type") || "";
  let parsed = text;
  if (text && (contentType.includes("json") || /^[\[{]/.test(text.trim()))) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    let hint = "";
    if (res.status === 401) {
      hint = config.authMode === "cookie"
        ? " Check ATLASSIAN_COOKIE: the session may have expired."
        : " Check ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN.";
    } else if (res.status === 403) {
      hint = " Your account lacks permission for this resource, or the XSRF check failed.";
    } else if (res.status === 404) {
      hint = " Not found, or not visible to your account.";
    } else if (res.status === 410) {
      hint = " This endpoint has been removed by Atlassian: use its replacement.";
    } else if (res.status === 429) {
      const retry = res.headers.get("retry-after");
      hint = ` Rate limited${retry ? `, retry after ${retry} s` : ""}.`;
    }
    const detail = describeErrorBody(parsed);
    throw new AtlassianError(
      `HTTP ${res.status} ${res.statusText || ""} on ${method} ${url.pathname}${detail ? `: ${detail}` : ""}.${hint}`.replace(/\s+\./g, "."),
      res.status,
      parsed
    );
  }

  if (text === "") return { ok: true, status: res.status };
  return parsed;
}

// ---------------------------------------------------------------------------
// Helpers for request bodies
// ---------------------------------------------------------------------------

// Wraps plain text in an Atlassian Document Format v1 document.
// Blank lines separate paragraphs; single line breaks become hardBreak nodes.
function textToAdf(text) {
  const normalized = String(text).replace(/\r\n?/g, "\n").trim();
  const paragraphs = normalized.split(/\n\s*\n/).filter((p) => p.trim() !== "");

  const content = paragraphs.map((para) => {
    const lines = para.split("\n");
    const inline = [];
    lines.forEach((line, i) => {
      if (i > 0) inline.push({ type: "hardBreak" });
      if (line !== "") inline.push({ type: "text", text: line });
    });
    // ADF forbids empty text nodes but allows an empty paragraph.
    return { type: "paragraph", content: inline.filter((n, i, arr) => !(n.type === "hardBreak" && i === arr.length - 1)) };
  });

  return {
    type: "doc",
    version: 1,
    content: content.length ? content : [{ type: "paragraph", content: [] }],
  };
}

function encodeKey(value) {
  return encodeURIComponent(String(value).trim());
}

// ---------------------------------------------------------------------------
// MCP server and tools
// ---------------------------------------------------------------------------

const server = new McpServer({ name: "atlassian-local-mcp", version: "1.0.0" });

function toText(result) {
  let text = typeof result === "string" ? result : JSON.stringify(result, null, 2);
  if (config.maxResponseChars > 0 && text.length > config.maxResponseChars) {
    text = `${text.slice(0, config.maxResponseChars)}\n\n[truncated: response was ${text.length} characters, limit MAX_RESPONSE_CHARS=${config.maxResponseChars}]`;
  }
  return text;
}

// Registers a tool whose handler returns data; errors become MCP tool errors with readable text.
function registerTool(name, definition, handler) {
  server.registerTool(name, definition, async (args) => {
    try {
      const result = await handler(args ?? {});
      return { content: [{ type: "text", text: toText(result) }] };
    } catch (err) {
      log(`${name} failed:`, err.message);
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  });
}

// ----- Jira -----------------------------------------------------------------

registerTool(
  "jira_get_issue",
  {
    title: "Get Jira issue",
    description: "Get a Jira issue by key or id (GET /rest/api/3/issue/{issueKey}).",
    inputSchema: {
      issueKey: z.string().min(1).describe("Issue key or id, e.g. PROJ-123"),
      fields: z
        .string()
        .optional()
        .describe("Comma-separated fields to return, e.g. summary,status,assignee. Default: all navigable fields"),
      expand: z.string().optional().describe("Comma-separated expansions, e.g. renderedFields,changelog,transitions"),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ issueKey, fields, expand }) =>
    atlassianFetch(`/rest/api/3/issue/${encodeKey(issueKey)}`, { query: { fields, expand } })
);

registerTool(
  "jira_search",
  {
    title: "Search Jira issues (JQL)",
    description:
      "Search Jira issues with JQL. Uses GET /rest/api/3/search/jql, which replaced the removed /rest/api/3/search. " +
      "Pass nextPageToken from a previous result to get the next page.",
    inputSchema: {
      jql: z.string().min(1).describe('JQL, e.g. project = PROJ AND status = "In Progress" ORDER BY updated DESC'),
      maxResults: z.number().int().min(1).max(5000).optional().default(50).describe("Issues per page (default 50)"),
      fields: z
        .string()
        .optional()
        .default("summary,status,assignee,priority,issuetype,updated")
        .describe("Comma-separated fields, or *all"),
      nextPageToken: z.string().optional().describe("Token from the previous page"),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ jql, maxResults, fields, nextPageToken }) =>
    atlassianFetch("/rest/api/3/search/jql", { query: { jql, maxResults, fields, nextPageToken } })
);

registerTool(
  "jira_add_comment",
  {
    title: "Add Jira comment",
    description:
      "Add a comment to a Jira issue (POST /rest/api/3/issue/{issueKey}/comment). " +
      "Plain text is wrapped in Atlassian Document Format: blank lines separate paragraphs, line breaks are kept.",
    inputSchema: {
      issueKey: z.string().min(1).describe("Issue key or id, e.g. PROJ-123"),
      text: z.string().min(1).describe("Comment text"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ issueKey, text }) =>
    atlassianFetch(`/rest/api/3/issue/${encodeKey(issueKey)}/comment`, {
      method: "POST",
      body: { body: textToAdf(text) },
    })
);

registerTool(
  "jira_update_issue",
  {
    title: "Update Jira issue",
    description:
      "Update fields of a Jira issue (PUT /rest/api/3/issue/{issueKey}). " +
      'fields example: {"summary": "New title", "labels": ["a","b"], "assignee": {"accountId": "..."}}. ' +
      "Rich-text fields such as description must be ADF objects. Status changes need a transition: use atlassian_raw_request " +
      "with POST /rest/api/3/issue/{key}/transitions.",
    inputSchema: {
      issueKey: z.string().min(1).describe("Issue key or id, e.g. PROJ-123"),
      fields: z.record(z.string(), z.any()).describe("Object of field id -> new value"),
      update: z
        .record(z.string(), z.any())
        .optional()
        .describe('Optional update operations, e.g. {"labels": [{"add": "x"}]}'),
      notifyUsers: z.boolean().optional().default(true).describe("Send notifications to watchers (default true)"),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  },
  async ({ issueKey, fields, update, notifyUsers }) => {
    const body = { fields };
    if (update && Object.keys(update).length) body.update = update;
    const result = await atlassianFetch(`/rest/api/3/issue/${encodeKey(issueKey)}`, {
      method: "PUT",
      query: { notifyUsers: notifyUsers === false ? "false" : undefined },
      body,
    });
    return result?.ok ? { ok: true, status: result.status, message: `Issue ${issueKey} updated` } : result;
  }
);

// ----- Confluence -----------------------------------------------------------

registerTool(
  "confluence_get_page",
  {
    title: "Get Confluence page",
    description:
      "Get a Confluence page with its body in storage format (GET /wiki/api/v2/pages/{pageId}?body-format=storage). " +
      "The result includes version.number, which confluence_update_page needs.",
    inputSchema: {
      pageId: z.union([z.string().min(1), z.number().int()]).describe("Numeric page id"),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ pageId }) =>
    atlassianFetch(`/wiki/api/v2/pages/${encodeKey(pageId)}`, { query: { "body-format": "storage" } })
);

registerTool(
  "confluence_search",
  {
    title: "Search Confluence (CQL)",
    description: "Search Confluence content with CQL (GET /wiki/rest/api/content/search).",
    inputSchema: {
      cql: z.string().min(1).describe('CQL, e.g. type = page AND space = DEV AND text ~ "release notes"'),
      limit: z.number().int().min(1).max(250).optional().default(25).describe("Max results (default 25)"),
      start: z.number().int().min(0).optional().describe("Offset for paging"),
      expand: z.string().optional().describe("Comma-separated expansions, e.g. space,version,body.storage"),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ cql, limit, start, expand }) =>
    atlassianFetch("/wiki/rest/api/content/search", { query: { cql, limit, start, expand } })
);

registerTool(
  "confluence_update_page",
  {
    title: "Update Confluence page",
    description:
      "Replace the title and body of a Confluence page (PUT /wiki/api/v2/pages/{pageId}). " +
      "htmlBody is Confluence storage format (XHTML). The new version number is currentVersion + 1; " +
      "if currentVersion is omitted, the page is read first to find it.",
    inputSchema: {
      pageId: z.union([z.string().min(1), z.number().int()]).describe("Numeric page id"),
      title: z.string().min(1).describe("Page title (send the current one to keep it)"),
      htmlBody: z.string().describe("Full new page body in storage format"),
      currentVersion: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("version.number from confluence_get_page; protects against overwriting someone else's edit"),
      versionMessage: z.string().optional().describe("Optional version comment"),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  async ({ pageId, title, htmlBody, currentVersion, versionMessage }) => {
    const id = String(pageId).trim();
    let version = currentVersion;
    let status = "current";

    if (version === undefined) {
      const page = await atlassianFetch(`/wiki/api/v2/pages/${encodeKey(id)}`);
      version = page?.version?.number;
      if (!Number.isInteger(version)) throw new Error(`Could not read the current version of page ${id}`);
      if (page.status === "draft") status = "draft";
    }

    const body = {
      id,
      status,
      title,
      body: { representation: "storage", value: htmlBody },
      version: { number: version + 1, ...(versionMessage ? { message: versionMessage } : {}) },
    };

    return atlassianFetch(`/wiki/api/v2/pages/${encodeKey(id)}`, { method: "PUT", body });
  }
);

registerTool(
  "confluence_add_comment",
  {
    title: "Add Confluence footer comment",
    description: "Add a footer comment to a Confluence page (POST /wiki/api/v2/footer-comments). htmlBody is storage format, e.g. <p>Looks good</p>.",
    inputSchema: {
      pageId: z.union([z.string().min(1), z.number().int()]).describe("Numeric page id"),
      htmlBody: z.string().min(1).describe("Comment body in storage format; plain text is wrapped in <p>"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ pageId, htmlBody }) => {
    const trimmed = htmlBody.trim();
    const value = trimmed.startsWith("<")
      ? trimmed
      : trimmed
          .split(/\n\s*\n/)
          .map((p) =>
            `<p>${p
              .replace(/&/g, "&amp;")
              .replace(/</g, "&lt;")
              .replace(/>/g, "&gt;")
              .replace(/\n/g, "<br/>")}</p>`
          )
          .join("");
    return atlassianFetch("/wiki/api/v2/footer-comments", {
      method: "POST",
      body: { pageId: String(pageId).trim(), body: { representation: "storage", value } },
    });
  }
);

// ----- Generic --------------------------------------------------------------

registerTool(
  "atlassian_raw_request",
  {
    title: "Raw Atlassian REST request",
    description:
      "Call any Jira or Confluence REST endpoint on the configured site. path starts with /, e.g. " +
      "/rest/api/3/myself, /rest/api/3/issue/PROJ-1/transitions, /wiki/api/v2/spaces?limit=10. " +
      "Query parameters may be written into path. body is sent as JSON.",
    inputSchema: {
      path: z.string().min(1).describe("Path on the site, starting with /"),
      method: z
        .enum(["GET", "POST", "PUT", "PATCH", "DELETE"])
        .optional()
        .default("GET")
        .describe("HTTP method (default GET)"),
      body: z
        .union([z.record(z.string(), z.any()), z.array(z.any()), z.string()])
        .optional()
        .describe("Request body: a JSON object/array, or a string sent as is"),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  async ({ path: p, method, body }) => atlassianFetch(p, { method, body })
);

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log(`ready: ${config.baseUrl}, auth mode "${config.authMode}"`);
}

process.on("unhandledRejection", (err) => log("unhandled rejection:", err?.stack || err));
process.on("uncaughtException", (err) => log("uncaught exception:", err?.stack || err));

main().catch((err) => {
  log("failed to start:", err?.stack || err);
  process.exit(1);
});
