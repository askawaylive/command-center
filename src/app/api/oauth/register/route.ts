import { NextResponse } from "next/server";
import { registerClient } from "@/lib/mcpAuth";

/** RFC 7591 Dynamic Client Registration. The client id is a signed list of its redirect URIs. */
export async function POST(req: Request) {
  let body: { client_name?: string; redirect_uris?: unknown; token_endpoint_auth_method?: string; grant_types?: string[]; response_types?: string[] };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_client_metadata", error_description: "Body must be JSON." }, { status: 400 });
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  const okUri = (u: string) => {
    try {
      const url = new URL(u);
      if (url.protocol === "https:") return true;
      return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    } catch {
      return false;
    }
  };
  if (!uris.length || uris.length > 10 || !uris.every(okUri)) {
    return NextResponse.json({ error: "invalid_redirect_uri", error_description: "Need https (or loopback http) redirect_uris." }, { status: 400 });
  }
  const clientId = registerClient(body.client_name, uris);
  const method = ["client_secret_post", "client_secret_basic"].includes(body.token_endpoint_auth_method ?? "") ? body.token_endpoint_auth_method! : "none";
  return NextResponse.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: body.client_name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      // Secrets aren't needed (PKCE protects the code), but hand one out if the client asked to use one.
      ...(method === "none" ? {} : { client_secret: "not-used", client_secret_expires_at: 0 }),
    },
    { status: 201 },
  );
}
