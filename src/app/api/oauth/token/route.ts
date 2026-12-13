import { NextResponse } from "next/server";
import { issueTokens, readClient, redeemCode, refreshOk } from "@/lib/mcpAuth";

const err = (error: string, error_description: string, status = 400) =>
  NextResponse.json({ error, error_description }, { status, headers: { "cache-control": "no-store" } });

export async function POST(req: Request) {
  const type = req.headers.get("content-type") ?? "";
  let form: URLSearchParams;
  if (type.includes("application/json")) {
    const j = (await req.json().catch(() => ({}))) as Record<string, string>;
    form = new URLSearchParams(j);
  } else {
    form = new URLSearchParams(await req.text());
  }

  // client_id may come in the body or in HTTP Basic auth.
  let clientId = form.get("client_id");
  const basic = /^Basic\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!clientId && basic) clientId = decodeURIComponent(Buffer.from(basic[1], "base64").toString("utf8").split(":")[0] ?? "");
  if (!clientId || !readClient(clientId)) return err("invalid_client", "Unknown client.", 401);

  const grant = form.get("grant_type");
  if (grant === "authorization_code") {
    const problem = redeemCode(form.get("code") ?? "", clientId, form.get("redirect_uri") ?? "", form.get("code_verifier") ?? "");
    if (problem) return err("invalid_grant", problem);
  } else if (grant === "refresh_token") {
    if (!refreshOk(form.get("refresh_token") ?? "", clientId)) return err("invalid_grant", "Refresh token is invalid or expired.");
  } else {
    return err("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }
  return NextResponse.json(issueTokens(clientId), { headers: { "cache-control": "no-store", pragma: "no-cache" } });
}
