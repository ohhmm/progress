import { ideasAccount } from "./passkeys.ts";

interface IdeasEnv {
  PASSKEYS: Parameters<typeof ideasAccount>[1];
  BOARD: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
}

interface Idea {
  id: string;
  title: string;
  notes?: string;
  kind?: string;
}

interface Category {
  id: string;
  name: string;
}

const styles = `<style>
  :root { color-scheme: light dark; font: 1rem/1.55 system-ui, sans-serif; --paper: #f7f3ed; --ink: #1f242c; --muted: #596171; --card: #fffaf3; --border: #dfd4c3; --accent: #b73f15; }
  @media (prefers-color-scheme: dark) { :root { --paper: #171a1f; --ink: #f4efe6; --muted: #c5c1b7; --card: #242933; --border: #3b404b; --accent: #b73f15; } }
  body { margin: 0; background: var(--paper); color: var(--ink); }
  main { max-width: 66rem; margin: auto; padding: clamp(1.2rem, 5vw, 4rem); }
  nav, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: .7rem; }
  nav { justify-content: space-between; }
  a { color: inherit; text-underline-offset: .22em; }
  h1, h2 { font-family: Georgia, serif; line-height: 1.04; }
  h1 { margin: .75em 0 .22em; font-size: clamp(3rem, 9vw, 6rem); letter-spacing: -.055em; }
  h2 { margin-top: 0; font-size: 1.65rem; }
  .intro, .category { color: var(--muted); }
  .intro { margin: 0 0 1.5rem; max-width: 42ch; font-size: 1.1rem; }
  .grid, .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; margin-top: 1.2rem; }
  .card { min-width: 0; padding: 1.2rem; border-radius: 1rem; border: 1px solid var(--border); background: var(--card); overflow-wrap: anywhere; }
  .card p:last-child { margin-bottom: 0; }
  .category { margin: 0 0 .6rem; font-size: .85rem; font-weight: 650; }
  form, label { display: grid; gap: .45rem; }
  form { gap: .8rem; }
  input, textarea, select, button { font: inherit; color: inherit; }
  input, textarea, select { border: 1px solid var(--border); border-radius: .45rem; background: var(--card); padding: .5rem; min-width: 0; }
  button, .button { border: 1px solid var(--border); border-radius: .6rem; background: var(--card); padding: .55rem .85rem; cursor: pointer; font-weight: 650; }
  .primary { background: var(--accent); color: white; border-color: transparent; }
  .button { text-decoration: none; }
  .notice { min-height: 1.5rem; color: var(--muted); }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
</style>`;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]!);

export async function myIdeas(request: Request, env: IdeasEnv) {
  const headers = { "Cache-Control": "no-store" };
  const account = await ideasAccount(request, env.PASSKEYS);
  if (!account) {
    if (request.method === "GET") return passkeyPage();
    return new Response("Passkey sign-in required.", { status: 401, headers });
  }
  const url = new URL(request.url);
  const board = env.BOARD.getByName("my-ideas:" + account);
  const endpoint = new URL("/api/board", url);
  if (request.method === "POST") {
    if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403, headers });
    if (request.headers.get("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded") {
      return new Response("Unsupported form encoding", { status: 415, headers });
    }
    const body = await request.text();
    if (body.length > 65536) return new Response("Request too large", { status: 413, headers });
    const form = new URLSearchParams(body);
    const action = form.get("action");
    if (action === "category-create" || action === "category-delete") {
      const change = action === "category-create"
        ? { type: "create", id: "category-" + crypto.randomUUID(), name: form.get("name") }
        : { type: "delete", id: form.get("id"), destination: form.get("destination") };
      if (action === "category-delete" && !change.id?.startsWith("category-")) {
        return new Response("Choose a custom category.", { status: 400, headers });
      }
      const response = await board.fetch(new Request(new URL("/api/categories", url), {
        method: "POST", body: JSON.stringify(change)
      }));
      if (!response.ok) return response;
      return new Response(null, { status: 303, headers: { ...headers, Location: "/my-ideas#categories" } });
    }
    const taskId = action === "create" ? crypto.randomUUID() : form.get("id");
    const title = form.get("title")?.trim() ?? "";
    const notes = form.get("notes") ?? "";
    const kind = form.get("kind") ?? "idea";
    if (!taskId || !/^[a-f0-9-]{36}$/.test(taskId) ||
        (action !== "delete" && (!(action === "create" || action === "patch") || !title || title.length > 200 || notes.length > 8000))) {
      return new Response("Invalid idea", { status: 400, headers });
    }
    const response = await board.fetch(new Request(endpoint, {
      method: "POST",
      body: JSON.stringify([{
        id: crypto.randomUUID(), type: action, taskId,
        patch: action === "create" ? { title, notes, kind, status: "backlog", created: Date.now() } : { title, notes, kind }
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
  const { tasks: ideas, categories } = await response.json() as { tasks: Idea[]; categories: Category[] };
  const choices = (selected: string) => categories.map(category =>
    `<option value="${escapeHtml(category.id)}"${category.id === selected ? " selected" : ""}>${escapeHtml(category.name)}</option>`
  ).join("");
  const customCategories = categories.filter(category => category.id.startsWith("category-"));
  const fields = (title = "", notes = "", kind = "idea") => `
    <label>Category <select name="kind">${choices(kind)}</select></label>
    <label>Title <input name="title" value="${escapeHtml(title)}" required maxlength="200"></label>
    <label>Notes <textarea name="notes" maxlength="8000">${escapeHtml(notes)}</textarea></label>`;
  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>My Ideas · Progress</title>
${styles}
<main>
  <nav><a href="/">Progress</a><form action="/my-ideas/passkey/sign-out" method="post"><button>Sign out</button></form></nav>
  <h1>My Ideas</h1>
  <p class="intro">A private place for your ideas and plans.</p>
  <div class="actions"><a class="button primary" href="#add">Add idea</a><a class="button" href="#categories">Manage categories</a></div>
  <div class="grid">
    <section class="card" id="add">
      <h2>New idea</h2>
      <form method="post" action="/my-ideas">
        ${fields()}
        <button class="primary" name="action" value="create">Save new idea</button>
      </form>
    </section>
    <section class="card" id="categories">
      <h2>Categories</h2>
      <p>${categories.map(category => escapeHtml(category.name)).join(" · ")}</p>
      <form method="post" action="/my-ideas">
        <label>Category name <input required maxlength="60" name="name"></label>
        <button name="action" value="category-create">Add category</button>
      </form>
      ${customCategories.length ? `<form method="post" action="/my-ideas" style="margin-top:1rem">
        <label>Remove category <select name="id">${customCategories.map(category => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`).join("")}</select></label>
        <label>Move its ideas to <select name="destination">${choices("idea")}</select></label>
        <button name="action" value="category-delete">Remove category</button>
      </form>` : ""}
    </section>
  </div>
  <div class="cards">
  ${ideas.map(idea => `<article class="card">
    <form method="post" action="/my-ideas">
      <input type="hidden" name="id" value="${escapeHtml(idea.id)}">
      ${fields(idea.title, idea.notes, idea.kind ?? "task")}
      <div class="actions">
        <button name="action" value="patch">Save idea</button>
        <button name="action" value="delete" formnovalidate>Delete idea</button>
      </div>
    </form>
  </article>`).join("")}
  </div>
</main>
</html>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}

function passkeyPage() {
  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>My Ideas · Progress</title>
${styles}
<main>
  <nav><a href="/">Progress</a></nav>
  <h1>My Ideas</h1>
  <p class="intro">A private place to capture ideas and decide what to do next.</p>
  <div class="actions">
    <button class="primary" type="button" data-open="add">Add idea</button>
    <button type="button" data-open="categories">Manage categories</button>
  </div>
  <section aria-labelledby="samples" style="margin-top:2.4rem">
    <h2 id="samples">Sample ideas</h2>
    <div class="cards">
      <article class="card"><p class="category">Ideas</p><h2>Start a weekend project</h2><p>Pick something small enough to finish in an afternoon.</p></article>
      <article class="card"><p class="category">Goals</p><h2>Read more this month</h2><p>Make a short reading list and choose the first book.</p></article>
      <article class="card"><p class="category">Tasks</p><h2>Plan a day outdoors</h2><p>Find a route, check the weather, and invite a friend.</p></article>
    </div>
  </section>
  <p id="status" class="notice" role="status"></p>
</main>
<script type="module">
  const status = document.querySelector("#status");
  const editButtons = [...document.querySelectorAll("[data-open]")];
  let busy = false;

  async function usePasskey(action) {
    const start = await fetch("/my-ideas/passkey/options?action=" + action, { method: "POST" });
    if (!start.ok) throw new Error();
    const { id, options } = await start.json();
    let credential;
    try {
      credential = action === "create"
        ? await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) })
        : await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
      if (!credential) throw new DOMException("", "NotAllowedError");
    } catch (error) {
      // Browsers report both a missing passkey and cancellation as NotAllowedError.
      if (action === "sign-in" && error.name === "NotAllowedError") return usePasskey("create");
      throw error;
    }
    const result = await fetch("/my-ideas/passkey/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, credential: credential.toJSON() })
    });
    if (!result.ok) throw new Error();
  }

  for (const button of editButtons) {
    button.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      for (const editButton of editButtons) editButton.disabled = true;
      status.textContent = "Checking your session...";
      try {
        const session = await fetch("/my-ideas/passkey/session", { method: "POST" });
        if (session.status === 401) {
          if (!window.PublicKeyCredential?.parseRequestOptionsFromJSON ||
              !window.PublicKeyCredential?.parseCreationOptionsFromJSON ||
              !window.PublicKeyCredential?.prototype.toJSON) {
            status.textContent = "Open My Ideas in a current browser that supports passkeys.";
            return;
          }
          status.textContent = "Complete the passkey prompt to continue.";
          await usePasskey("sign-in");
        } else if (!session.ok) {
          throw new Error();
        }
        history.replaceState(null, "", "/my-ideas#" + button.dataset.open);
        location.reload();
      } catch {
        status.textContent = "Your board is unchanged. Choose an edit action to try again.";
      } finally {
        busy = false;
        for (const editButton of editButtons) editButton.disabled = false;
      }
    });
  }
</script>
</html>`, { headers: { "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8" } });
}
