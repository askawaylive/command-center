import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * A small OAuth 2.1 server so Claude (claude.ai, Desktop, mobile, Claude Code) can connect to
 * Command Center's MCP endpoint. Sign-in uses the app's own password (APP_PASSWORD).
 *
 * Everything is stateless: client ids, codes and tokens are HMAC-signed blobs. The signing key
 * is derived from SESSION_SECRET + APP_PASSWORD, so changing the app password signs every
 * connected Claude out.
 */

const ACCESS_TTL = 60 * 60; // 1 hour
const REFRESH_TTL = 60 * 60 * 24 * 90; // 90 days
const CODE_TTL = 5 * 60;

function key() {
  const secret = process.env.SESSION_SECRET || process.env.APP_PASSWORD || "";
  return createHash("sha256").update(`cc-mcp-oauth-v1:${secret}:${process.env.APP_PASSWORD ?? ""}`).digest();
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function sign(payload: Record<string, unknown>) {
  const body = b64(JSON.stringify(payload));
  const mac = createHmac("sha256", key()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

function verify<T extends { typ: string; exp?: number }>(token: string | null | undefined, typ: string): T | undefined {
  if (!token) return undefined;
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return undefined;
  const want = createHmac("sha256", key()).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
    if (p.typ !== typ) return undefined;
    if (p.exp && p.exp < Date.now() / 1000) return undefined;
    return p;
  } catch {
    return undefined;
  }
}

const now = () => Math.floor(Date.now() / 1000);

export function passwordOk(password: string | null | undefined) {
  const expected = process.env.APP_PASSWORD ?? "";
  if (!expected || !password) return false;
  const a = createHash("sha256").update(password).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/* ---------- clients (Dynamic Client Registration) ---------- */

interface Client {
  typ: "client";
  name?: string;
  redirects: string[];
}

export function registerClient(name: string | undefined, redirects: string[]) {
  return sign({ typ: "client", name: name?.slice(0, 80), redirects } satisfies Client);
}

export function readClient(clientId: string | null) {
  return verify<Client>(clientId, "client");
}

/** Loopback redirects (Claude Code) may use any port. */
function sameRedirect(registered: string, given: string) {
  if (registered === given) return true;
  try {
    const r = new URL(registered);
    const g = new URL(given);
    const loop = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]";
    return r.protocol === "http:" && g.protocol === "http:" && loop(r.hostname) && r.hostname === g.hostname && r.pathname === g.pathname;
  } catch {
    return false;
  }
}

export function redirectAllowed(client: Client, redirect: string) {
  return client.redirects.some((r) => sameRedirect(r, redirect));
}

/* ---------- authorization codes ---------- */

interface Code {
  typ: "code";
  cid: string; // hash of the client id
  redirect: string;
  challenge: string;
  exp: number;
  n: string;
}

const hashId = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 22);

export function issueCode(clientId: string, redirect: string, challenge: string) {
  return sign({ typ: "code", cid: hashId(clientId), redirect, challenge, exp: now() + CODE_TTL, n: b64(randomBytes(9)) } satisfies Code);
}

// One server instance, so remembering used codes in memory is enough to stop replays.
const usedCodes = new Map<string, number>();

export function redeemCode(code: string, clientId: string, redirect: string, verifier: string): string | undefined {
  const c = verify<Code>(code, "code");
  if (!c) return "Code is invalid or expired.";
  if (c.cid !== hashId(clientId)) return "Code was issued to another client.";
  if (c.redirect !== redirect) return "redirect_uri does not match.";
  const computed = createHash("sha256").update(verifier).digest("base64url");
  if (computed !== c.challenge) return "PKCE check failed.";
  for (const [k, exp] of usedCodes) if (exp < now()) usedCodes.delete(k);
  if (usedCodes.has(c.n)) return "Code was already used.";
  usedCodes.set(c.n, c.exp);
  return undefined;
}

/* ---------- tokens ---------- */

export function issueTokens(clientId: string) {
  const cid = hashId(clientId);
  return {
    access_token: sign({ typ: "at", cid, exp: now() + ACCESS_TTL, n: b64(randomBytes(6)) }),
    token_type: "Bearer",
    expires_in: ACCESS_TTL,
    refresh_token: sign({ typ: "rt", cid, exp: now() + REFRESH_TTL, n: b64(randomBytes(6)) }),
    scope: "tasks",
  };
}

export function refreshOk(refreshToken: string, clientId: string) {
  const r = verify<{ typ: string; cid: string; exp: number }>(refreshToken, "rt");
  return Boolean(r && r.cid === hashId(clientId));
}

/** True when the request carries a valid access token, or the optional fixed MCP_TOKEN. */
export function bearerOk(req: Request) {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return false;
  const token = m[1].trim();
  const fixed = process.env.MCP_TOKEN;
  if (fixed && fixed.length >= 24) {
    const a = createHash("sha256").update(token).digest();
    const b = createHash("sha256").update(fixed).digest();
    if (timingSafeEqual(a, b)) return true;
  }
  return Boolean(verify(token, "at"));
}
