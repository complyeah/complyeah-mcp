#!/usr/bin/env node
// complyeah-mcp — a Model Context Protocol server that lets an AI assistant use
// the complyeah API: list domains and scans, read findings, and start a scan.
//
// It is a THIN client of the public REST API at COMPLYEAH_API_URL (default
// https://api.complyeah.com). Authentication is the same API key you create on
// your account's API page, supplied via the COMPLYEAH_API_KEY environment
// variable — a stdio MCP server takes its credential from the environment, never
// from the model. This package contains only code that calls the documented API.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const API_URL = (process.env.COMPLYEAH_API_URL ?? "https://api.complyeah.com").replace(/\/+$/, "");
const API_KEY = process.env.COMPLYEAH_API_KEY;

if (!API_KEY) {
  // stderr, never stdout: stdout is the MCP protocol channel.
  console.error(
    "complyeah-mcp: COMPLYEAH_API_KEY is not set. Create a key on your complyeah account's API page and provide it in the environment.",
  );
  process.exit(1);
}

type ApiInit = { method?: string; body?: unknown; idempotencyKey?: string };

async function api(path: string, init: ApiInit = {}): Promise<unknown> {
  const headers: Record<string, string> = { Authorization: `Bearer ${API_KEY}` };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.idempotencyKey) headers["Idempotency-Key"] = init.idempotencyKey;

  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `request failed (${res.status})`;
    throw new Error(`${msg} [HTTP ${res.status}]`);
  }
  return data;
}

function jsonResult(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}
function errResult(e: unknown) {
  return {
    content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
    isError: true,
  };
}

const server = new McpServer({ name: "complyeah", version: "0.1.0" });

server.registerTool(
  "whoami",
  {
    title: "Who am I",
    description: "Confirm the configured API key and return the account it belongs to.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    try {
      return jsonResult(await api("/v1/me"));
    } catch (e) {
      return errResult(e);
    }
  },
);

server.registerTool(
  "list_domains",
  {
    title: "List domains",
    description: "List your domains and their verification status. Only verified domains can be scanned.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    try {
      return jsonResult(await api("/v1/domains"));
    } catch (e) {
      return errResult(e);
    }
  },
);

server.registerTool(
  "list_scans",
  {
    title: "List scans",
    description: "List your scans, most recent first, with their status and tier.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    try {
      return jsonResult(await api("/v1/scans"));
    } catch (e) {
      return errResult(e);
    }
  },
);

server.registerTool(
  "get_scan",
  {
    title: "Get scan",
    description: "Retrieve one scan and its status by id.",
    inputSchema: { scan_id: z.string().describe("The scan id (UUID).") },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ scan_id }) => {
    try {
      return jsonResult(await api(`/v1/scans/${encodeURIComponent(scan_id)}`));
    } catch (e) {
      return errResult(e);
    }
  },
);

server.registerTool(
  "get_findings",
  {
    title: "Get findings",
    description:
      "List a scan's findings — severity, CVSS, evidence, remediation, and a stable fingerprint for de-duplication.",
    inputSchema: { scan_id: z.string().describe("The scan id (UUID).") },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ scan_id }) => {
    try {
      return jsonResult(await api(`/v1/scans/${encodeURIComponent(scan_id)}/findings`));
    } catch (e) {
      return errResult(e);
    }
  },
);

server.registerTool(
  "trigger_scan",
  {
    title: "Start a scan",
    description:
      "Start a scan on a verified domain. A comprehensive scan spends one $50 scan credit; omit the tier for a free shallow posture scan. The domain must be verified and authorized.",
    inputSchema: {
      domain_id: z.string().describe("The verified domain id (from list_domains)."),
      tier: z
        .enum(["shallow", "comprehensive"])
        .optional()
        .describe("shallow (free posture snapshot) or comprehensive (full pentest, spends one credit). Default shallow."),
      idempotency_key: z
        .string()
        .optional()
        .describe("Optional client-chosen key so a retried request never starts (or charges for) a second scan."),
    },
    // Not read-only: this starts a scan and can spend a credit. Hosts should
    // prompt for consent before calling it.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async ({ domain_id, tier, idempotency_key }) => {
    try {
      return jsonResult(
        await api("/v1/scans", { method: "POST", body: { domain_id, tier }, idempotencyKey: idempotency_key }),
      );
    } catch (e) {
      return errResult(e);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`complyeah-mcp ready (API ${API_URL})`);
