import { NextResponse } from "next/server";
import { publicOrigin } from "@/lib/origin";

/** RFC 9728 protected resource metadata for the MCP endpoint (served at /.well-known/oauth-protected-resource). */
export async function GET(req: Request) {
  const origin = publicOrigin(req);
  return NextResponse.json(
    {
      resource: `${origin}/api/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      scopes_supported: ["tasks"],
      resource_name: "Command Center",
    },
    { headers: { "access-control-allow-origin": "*" } },
  );
}
