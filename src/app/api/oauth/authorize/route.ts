import { issueCode, passwordOk, readClient, redirectAllowed } from "@/lib/mcpAuth";

/**
 * OAuth authorize step: Claude sends Scott here when he connects the Command Center connector.
 * He types the app password once, and Claude gets a code it trades for tokens.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(body: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect Claude to Command Center</title>
<style>
  :root{color-scheme:light dark}
  body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 ui-sans-serif,system-ui,-apple-system,sans-serif;background:#faf9f5;color:#1f1e1d}
  @media (prefers-color-scheme:dark){body{background:#1f1e1d;color:#f5f4ef}.card{background:#262624!important;border-color:#3a3936!important}input{background:#1f1e1d!important;color:inherit;border-color:#4a4945!important}}
  .card{width:min(380px,92vw);background:#fff;border:1px solid #e8e6dc;border-radius:16px;padding:28px}
  h1{font:600 22px/1.25 ui-serif,Georgia,serif;margin:0 0 8px}
  p{margin:0 0 16px;opacity:.8}
  ul{margin:0 0 18px;padding-left:18px;opacity:.8}
  input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d9d6cc;border-radius:10px;font:inherit;margin-bottom:12px}
  button{width:100%;padding:10px;border:0;border-radius:10px;background:#c96442;color:#fff;font:600 15px system-ui;cursor:pointer}
  .err{color:#c0392b;margin-bottom:12px}
  .small{font-size:12px;opacity:.6;margin-top:14px}
</style></head><body><div class="card">${body}</div></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" } },
  );
}

interface Params {
  client_id: string;
  redirect_uri: string;
  state: string;
  code_challenge: string;
  code_challenge_method: string;
  response_type: string;
}

function readParams(src: URLSearchParams): Params {
  const g = (k: string) => src.get(k) ?? "";
  return {
    client_id: g("client_id"),
    redirect_uri: g("redirect_uri"),
    state: g("state"),
    code_challenge: g("code_challenge"),
    code_challenge_method: g("code_challenge_method"),
    response_type: g("response_type"),
  };
}

/** Returns an error page for requests that can't safely redirect back, or undefined if the request is good. */
function check(p: Params) {
  const client = readClient(p.client_id);
  if (!client) return page("<h1>Unknown app</h1><p>This connection link isn't valid. Remove the connector in Claude and add it again.</p>", 400);
  if (!p.redirect_uri || !redirectAllowed(client, p.redirect_uri)) return page("<h1>Bad redirect</h1><p>The app asked to return somewhere it didn't register.</p>", 400);
  if (p.response_type !== "code" || p.code_challenge_method !== "S256" || !p.code_challenge) {
    const u = new URL(p.redirect_uri);
    u.searchParams.set("error", "invalid_request");
    u.searchParams.set("error_description", "Need response_type=code with an S256 code_challenge.");
    if (p.state) u.searchParams.set("state", p.state);
    return Response.redirect(u.toString(), 302);
  }
  return undefined;
}

function form(p: Params, error?: string) {
  const client = readClient(p.client_id);
  const who = client?.name || "Claude";
  const host = (() => {
    try {
      return new URL(p.redirect_uri).host;
    } catch {
      return "";
    }
  })();
  const hidden = Object.entries(p)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join("");
  return page(
    `<h1>Connect ${esc(who)} to Command Center</h1>
<p>This lets it:</p>
<ul><li>see your businesses, launches and open tasks</li><li>add new tasks to them</li></ul>
${error ? `<div class="err">${esc(error)}</div>` : ""}
<form method="post" action="/api/oauth/authorize">${hidden}
<input type="password" name="password" placeholder="Command Center password" autofocus required autocomplete="current-password">
<button type="submit">Allow</button></form>
<div class="small">You'll be sent back to ${esc(host)}. Changing the app password disconnects it.</div>`,
    error ? 401 : 200,
  );
}

export async function GET(req: Request) {
  const p = readParams(new URL(req.url).searchParams);
  return check(p) ?? form(p);
}

export async function POST(req: Request) {
  const body = new URLSearchParams(await req.text());
  const p = readParams(body);
  const bad = check(p);
  if (bad) return bad;
  if (!passwordOk(body.get("password"))) {
    await new Promise((r) => setTimeout(r, 800)); // slow down guessing
    return form(p, "That password didn't match.");
  }
  const u = new URL(p.redirect_uri);
  u.searchParams.set("code", issueCode(p.client_id, p.redirect_uri, p.code_challenge));
  if (p.state) u.searchParams.set("state", p.state);
  return new Response(null, { status: 302, headers: { location: u.toString(), "cache-control": "no-store" } });
}
