import { NextResponse } from "next/server";
import { publicOrigin } from "@/lib/origin";

/** RFC 8414 authorization server metadata (served at /.well-known/oauth-authorization-server). */
export async function GET(req: Request) {
  const origin = publicOrigin(req);
  return NextResponse.json(
    {
      issuer: origin,
      authorization_endpoint: `${origin}/api/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: ["tasks"],
    },
    { headers: { "access-control-allow-origin": "*" } },
  );
}
