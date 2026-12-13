import { DurableObject } from "cloudflare:workers";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse
} from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

const cookie = "__Host-progress-ideas";
const sessionSeconds = 60 * 60 * 24 * 30;
const headers = { "Cache-Control": "no-store" };
type PasskeyNamespace = { getByName(name: string): { fetch(request: Request): Promise<Response> } };

export async function ideasAccount(request: Request, namespace: PasskeyNamespace) {
  const token = request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-progress-ideas=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!token) return null;
  const origin = new URL(request.url).origin;
  const response = await namespace.getByName(origin).fetch(new Request(new URL("/session", origin), {
    headers: { Authorization: token }
  }));
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Session lookup failed");
  return await response.text();
}

export async function ideasOwner(request: Request, namespace: PasskeyNamespace) {
  const account = await ideasAccount(request, namespace);
  if (!account) return null;
  const origin = new URL(request.url).origin;
  const response = await namespace.getByName(origin).fetch(new Request(new URL("/owner", origin)));
  const owner = response.ok ? await response.text() : null;
  console.log("owner lookup", { account, status: response.status, owner });
  return response.ok && owner === account ? account : null;
}

export async function passkeyRequest(request: Request, namespace: PasskeyNamespace) {
  const url = new URL(request.url);
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...headers, Allow: "POST" } });
  if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403, headers });
  if (url.pathname === "/my-ideas/passkey/session") {
    try {
      return new Response(null, { status: await ideasAccount(request, namespace) ? 204 : 401, headers });
    } catch {
      return new Response("Session lookup unavailable.", { status: 503, headers });
    }
  }
  return namespace.getByName(url.origin).fetch(request);
}

export class Passkeys extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, challenge TEXT, action TEXT, account TEXT, expires INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, account TEXT, public_key BLOB, counter INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, account TEXT, expires INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)");
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    if (url.pathname === "/owner") {
      const row = sql.exec("SELECT value FROM settings WHERE key = 'owner'").toArray()[0];
      return row ? new Response(row.value, { headers }) : new Response(null, { status: 404, headers });
    }
    if (url.pathname === "/session") {
      const token = request.headers.get("Authorization");
      const row = token && sql.exec<{ account: string }>("SELECT account FROM sessions WHERE digest = ? AND expires > ?", await digest(token), now).toArray()[0];
      return row ? new Response(row.account, { headers }) : new Response(null, { status: 401, headers });
    }
    if (url.pathname === "/my-ideas/passkey/sign-out") {
      const token = request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-progress-ideas=([a-f0-9]{64})(?:;|$)/)?.[1];
      if (token) sql.exec("DELETE FROM sessions WHERE digest = ?", await digest(token));
      return new Response(null, { status: 303, headers: { ...headers, Location: "/my-ideas", "Set-Cookie": sessionCookie("", 0) } });
    }
    const rpID = url.hostname;
    if (url.pathname === "/my-ideas/passkey/options") {
      const action = url.searchParams.get("action");
      if (action !== "sign-in" && action !== "create") return new Response(null, { status: 400, headers });
      const account = action === "create" ? crypto.randomUUID() : null;
      const options = account
        ? await generateRegistrationOptions({
            rpID, rpName: "Progress", userID: new TextEncoder().encode(account),
            userName: "Progress " + account.slice(0, 8), attestationType: "none",
            authenticatorSelection: { residentKey: "required", userVerification: "required" }
          })
        : await generateAuthenticationOptions({ rpID, userVerification: "required" });
      const id = crypto.randomUUID();
      sql.exec("DELETE FROM challenges WHERE expires <= ?", now);
      sql.exec("INSERT INTO challenges VALUES (?, ?, ?, ?, ?)", id, options.challenge, action, account, now + 300000);
      return Response.json({ id, options }, { headers });
    }
    if (url.pathname !== "/my-ideas/passkey/verify") return new Response(null, { status: 404, headers });
    const body = await request.text();
    if (body.length > 65536) return new Response(null, { status: 413, headers });
    try {
      const { id, credential } = JSON.parse(body) as {
        id: string; credential: AuthenticationResponseJSON | RegistrationResponseJSON;
      };
      const challenge = sql.exec<{ challenge: string; action: string; account: string | null }>(
        "DELETE FROM challenges WHERE id = ? AND expires > ? RETURNING challenge, action, account", id, now
      ).toArray()[0];
      if (!challenge) return new Response("Passkey request expired.", { status: 400, headers });
      const expected = { expectedChallenge: challenge.challenge, expectedOrigin: url.origin, expectedRPID: rpID, requireUserVerification: true };
      let account = challenge.account;
      if (account) {
        const result = await verifyRegistrationResponse({ ...expected, response: credential as RegistrationResponseJSON });
        if (!result.verified) return new Response(null, { status: 401, headers });
        const key = result.registrationInfo.credential;
        sql.exec("INSERT INTO credentials VALUES (?, ?, ?, ?)", key.id, account, key.publicKey, key.counter);
        // The first passkey account created on this origin owns the shared My Ideas board.
        sql.exec("INSERT OR IGNORE INTO settings (key, value) VALUES ('owner', ?)", account);
      } else {
        const key = sql.exec<{ account: string; public_key: ArrayBuffer; counter: number }>(
          "SELECT account, public_key, counter FROM credentials WHERE id = ?", credential.id
        ).toArray()[0];
        if (!key) return new Response("Passkey not registered.", { status: 401, headers });
        const result = await verifyAuthenticationResponse({
          ...expected, response: credential as AuthenticationResponseJSON,
          credential: { id: credential.id, publicKey: new Uint8Array(key.public_key), counter: key.counter }
        });
        if (!result.verified) return new Response(null, { status: 401, headers });
        const updated = sql.exec("UPDATE credentials SET counter = ? WHERE id = ? AND counter = ?",
          result.authenticationInfo.newCounter, credential.id, key.counter);
        if (updated.rowsWritten !== 1) return new Response(null, { status: 409, headers });
        account = key.account;
      }
      const token = hex(crypto.getRandomValues(new Uint8Array(32)));
      const hash = await digest(token);
      sql.exec("DELETE FROM sessions WHERE expires <= ?", now);
      sql.exec("INSERT INTO sessions VALUES (?, ?, ?)", hash, account, now + sessionSeconds * 1000);
      return new Response(null, { status: 204, headers: { ...headers, "Set-Cookie": sessionCookie(token, sessionSeconds) } });
    } catch {
      return new Response("Passkey verification failed.", { status: 400, headers });
    }
  }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
async function digest(token: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
}

function sessionCookie(token: string, age: number) {
  return `${cookie}=${token}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
}
