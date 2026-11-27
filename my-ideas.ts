import { accessIdentity } from "./access-identity.ts";

interface IdeasEnv {
  IDEAS_ACCESS_ISSUER?: string;
  IDEAS_ACCESS_AUD?: string;
  BOARD: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
}

interface Idea {
  id: string;
  title: string;
  notes?: string;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]!);

export async function myIdeas(request: Request, env: IdeasEnv) {
  const headers = { "Cache-Control": "no-store" };
  const { IDEAS_ACCESS_ISSUER: issuer, IDEAS_ACCESS_AUD: audience } = env;
  if (!issuer || !audience) return new Response("My Ideas is unavailable on this deployment.", { status: 503, headers });
  const identity = await accessIdentity(request, issuer, audience);
  if (!identity) return new Response("Cloudflare Access sign-in is required to open My Ideas.", { status: 403, headers });
  const url = new URL(request.url);
  const board = env.BOARD.getByName(JSON.stringify(["my-ideas", issuer, identity.subject]));
  const endpoint = new URL("/api/tasks", url);
  if (request.method === "POST") {
    if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403, headers });
    if (request.headers.get("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded") {
      return new Response("Unsupported form encoding", { status: 415, headers });
    }
    const body = await request.text();
    if (body.length > 65536) return new Response("Request too large", { status: 413, headers });
    const form = new URLSearchParams(body);
    const action = form.get("action");
    const taskId = action === "create" ? crypto.randomUUID() : form.get("id");
    const title = form.get("title")?.trim() ?? "";
    const notes = form.get("notes") ?? "";
    if (!taskId || !/^[a-f0-9-]{36}$/.test(taskId) ||
        (action !== "delete" && (!(action === "create" || action === "patch") || !title || title.length > 200 || notes.length > 8000))) {
      return new Response("Invalid idea", { status: 400, headers });
    }
    const response = await board.fetch(new Request(endpoint, {
      method: "POST",
      body: JSON.stringify([{
        id: crypto.randomUUID(), type: action, taskId,
        patch: action === "create" ? { title, notes, kind: "idea", status: "backlog", created: Date.now() } : { title, notes }
      }])
    }));
    if (!response.ok) return response;
    return new Response(null, { status: 303, headers: { ...headers, Location: "/my-ideas" } });
  }
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { ...headers, Allow: "GET, POST" } });
  }
  const response = await board.fetch(new Request(endpoint));
  if (!response.ok) return response;
  const ideas = await response.json() as Idea[];
  const fields = (title = "", notes = "") => `
    <label>Title <input name="title" value="${escapeHtml(title)}" required maxlength="200"></label>
    <label>Notes <textarea name="notes" maxlength="8000">${escapeHtml(notes)}</textarea></label>`;
  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>My Ideas · Progress</title>
<style>
  :root { color-scheme: light dark; font: 1rem system-ui, sans-serif; }
  main { max-width: 42rem; margin: auto; padding: 1rem; }
  form { display: grid; gap: .5rem; margin-block: .75rem; }
  label { display: grid; gap: .25rem; }
  input, textarea, button { font: inherit; padding: .45rem; }
  button { justify-self: start; }
  article { border-block-start: 1px solid GrayText; padding-block: .75rem; }
</style>
<main>
  <a href="/">Home</a>
  <h1>My Ideas</h1>
  <p>${escapeHtml(identity.email)}</p>
  <form method="post" action="/my-ideas">
    ${fields()}
    <button name="action" value="create">Add idea</button>
  </form>
  ${ideas.map(idea => `<article>
    <form method="post" action="/my-ideas">
      <input type="hidden" name="id" value="${escapeHtml(idea.id)}">
      ${fields(idea.title, idea.notes)}
      <button name="action" value="patch">Save idea</button>
      <button name="action" value="delete" formnovalidate>Delete idea</button>
    </form>
  </article>`).join("")}
</main>
</html>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}
