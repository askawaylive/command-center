import { bearerOk } from "@/lib/mcpAuth";
import { TOOLS, ToolError, callTool } from "@/lib/mcpTools";
import { publicOrigin } from "@/lib/origin";

/**
 * Remote MCP server (Streamable HTTP, stateless, JSON responses) so Claude can list
 * Command Center's projects and add tasks. Auth: OAuth access token from /api/oauth/*,
 * or the fixed MCP_TOKEN env var if one is set.
 */

export const dynamic = "force-dynamic";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });

function unauthorized(req: Request) {
  const meta = `${publicOrigin(req)}/.well-known/oauth-protected-resource/api/mcp`;
  return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Sign in required." } }, 401, {
    "www-authenticate": `Bearer resource_metadata="${meta}", scope="tasks"`,
  });
}

async function handle(msg: Rpc): Promise<unknown | undefined> {
  const id = msg.id ?? null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (msg.id === undefined) return undefined; // notification: nothing to answer

  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      return ok({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "command-center", title: "Command Center", version: "1.0.0" },
        instructions:
          "Scott's Command Center: his businesses (projects) and their tasks. Use add_task to file a task under a project such as Askaway, Sitcom, Home Love, Little Tandem or Paint & Co. Use list_projects when unsure of the name.",
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
      try {
        const out = await callTool(name, args);
        return ok({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false });
      } catch (e) {
        const text = e instanceof ToolError ? e.message : "Command Center couldn't do that right now. Try again in a minute.";
        if (!(e instanceof ToolError)) console.error("[mcp] tool failed", name, e);
        return ok({ content: [{ type: "text", text }], isError: true });
      }
    }
    case "resources/list":
      return ok({ resources: [] });
    case "prompts/list":
      return ok({ prompts: [] });
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

export async function POST(req: Request) {
  if (!bearerOk(req)) return unauthorized(req);
  let body: Rpc | Rpc[];
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(handle))).filter((r) => r !== undefined);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const out = await handle(body);
  return out === undefined ? new Response(null, { status: 202 }) : json(out);
}

// No server-to-client stream and no sessions in this stateless server.
export async function GET(req: Request) {
  if (!bearerOk(req)) return unauthorized(req);
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}

export async function DELETE() {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
