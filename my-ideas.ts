import { compareRank, rankBetween, rankOf, isRank, promoteRank } from "./rank.js";
import { ideasAccount, ideasOwner } from "./passkeys.ts";

interface IdeasEnv {
  PASSKEYS: Parameters<typeof ideasAccount>[1];
  BOARD: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
}

interface Idea {
  id: string;
  title: string;
  notes?: string;
  kind?: string;
  rank?: string;
}

interface Category {
  id: string;
  name: string;
}

interface DonationRequest {
  idea: Idea;
  note: string;
  created: number;
  requestId: string;
}

const headers = { "Cache-Control": "no-store" };
const donationLink = "https://donate.stripe.com/28EcMXgGdajt6oHbBk3gk00";
const donationRequestTitle = "Donation request";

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
  .banner { padding: .8rem 1rem; border: 1px solid var(--border); border-radius: .8rem; background: var(--card); }
  .pending { border-color: var(--accent); }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
</style>`;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]!);

export async function myIdeas(request: Request, env: IdeasEnv) {
  const url = new URL(request.url);
  // Ideas live on the shared board so they appear on /board alongside goals and tasks.
  const board = env.BOARD.getByName("taskflow");
  const endpoint = new URL("/api/board", url);
  const [account, owner] = await Promise.all([ideasAccount(request, env.PASSKEYS), ideasOwner(request, env.PASSKEYS)]);
  const isOwner = account !== null && account === owner;
  console.log("myIdeas session", { method: request.method, account, owner, isOwner });

  if (request.method === "POST") {
    if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403, headers });
    if (request.headers.get("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded") {
      return new Response("Unsupported form encoding", { status: 415, headers });
    }
    const body = await request.text();
    if (body.length > 65536) return new Response("Request too large", { status: 413, headers });
    const form = new URLSearchParams(body);
    const action = form.get("action");

    // Visitors ask for a donation-based move; the owner confirms and it takes effect.
    // Requests live on a separate board so they never appear on the shared /board.
    if (action === "donate-request") {
      const id = form.get("id") ?? "";
      if (!/^[a-f0-9-]{36}$/.test(id)) return new Response("Invalid idea", { status: 400, headers });
      const note = (form.get("note") ?? "").trim().slice(0, 200);
      const { tasks } = await (await board.fetch(new Request(endpoint))).json() as { tasks: Idea[] };
      if (!tasks.some(task => task.id === id)) return new Response("Idea not found.", { status: 404, headers });
      const requests = env.BOARD.getByName("my-ideas-requests");
      const response = await requests.fetch(new Request(endpoint, {
        method: "POST",
        body: JSON.stringify([{
          id: crypto.randomUUID(), type: "create", taskId: crypto.randomUUID(),
          patch: { title: donationRequestTitle, notes: JSON.stringify({ ideaId: id, note, created: Date.now() }), kind: "idea", status: "backlog", created: Date.now() }
        }])
      }));
      if (!response.ok) return response;
      return new Response(null, { status: 303, headers: { ...headers, Location: "/my-ideas#pending" } });
    }

    // Donation confirmations and promotions are owner-only operations.
    if (action === "donate-confirm" || action === "promote") {
      if (!isOwner) return new Response("Only the board owner can confirm donations or move ideas.", { status: 403, headers });
      const id = form.get("id") ?? "";
      if (!/^[a-f0-9-]{36}$/.test(id)) return new Response("Invalid idea", { status: 400, headers });
      const { tasks } = await (await board.fetch(new Request(endpoint))).json() as { tasks: Idea[] };
      const idea = tasks.find(task => task.id === id);
      if (!idea) return new Response("Idea not found.", { status: 404, headers });
      // Move the idea one position up within the ranked list.
      const ranked = tasks.filter(task => isRank(task.rank)).sort(compareRank);
      const rank = promoteRank(ranked, idea);
      const operations = [];
      if (rank) operations.push({ id: crypto.randomUUID(), type: "patch", taskId: id, patch: { rank } });
      if (action === "donate-confirm") {
        const requestId = form.get("requestId") ?? "";
        if (/^[a-f0-9-]{36}$/.test(requestId)) {
          const requests = env.BOARD.getByName("my-ideas-requests");
          const removal = await requests.fetch(new Request(endpoint, {
            method: "POST",
            body: JSON.stringify([{ id: crypto.randomUUID(), type: "delete", taskId: requestId }])
          }));
          if (!removal.ok) return removal;
        }
      }
      if (operations.length) {
        const response = await board.fetch(new Request(endpoint, {
          method: "POST",
          body: JSON.stringify(operations)
        }));
        if (!response.ok) return response;
      }
      return new Response(null, { status: 303, headers: { ...headers, Location: "/my-ideas" } });
    }

    // Everyone may add ideas; new ideas land at the bottom of the shared list.
    if (action === "create") {
      const title = form.get("title")?.trim() ?? "";
      const notes = form.get("notes") ?? "";
      const kind = form.get("kind") ?? "idea";
      if (!title || title.length > 200 || notes.length > 8000) return new Response("Invalid idea", { status: 400, headers });
      const { tasks } = await (await board.fetch(new Request(endpoint))).json() as { tasks: Idea[] };
      const ranked = tasks.filter(task => isRank(task.rank)).sort(compareRank);
      const bottom = ranked.at(-1);
      const rank = bottom ? rankBetween(rankOf(bottom), null) : rankBetween(null, null);
      const response = await board.fetch(new Request(endpoint, {
        method: "POST",
        body: JSON.stringify([{
          id: crypto.randomUUID(), type: "create", taskId: crypto.randomUUID(),
          patch: { title, notes, kind, status: "backlog", created: Date.now(), rank }
        }])
      }));
      if (!response.ok) return response;
      return new Response(null, { status: 303, headers: { ...headers, Location: "/my-ideas" } });
    }

    // Editing, deleting, and category management require the owner session.
    if (!isOwner) return new Response("Only the board owner can edit ideas.", { status: 403, headers });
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
    const taskId = form.get("id") ?? "";
    const title = form.get("title")?.trim() ?? "";
    const notes = form.get("notes") ?? "";
    const kind = form.get("kind") ?? "idea";
    if (!/^[a-f0-9-]{36}$/.test(taskId) ||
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
  // The shared board also holds goals and tasks; My Ideas lists only the Ideas category.
  const isIdea = (item: Idea) => (item.kind ?? "idea") === "idea";
  const visible = ideas.filter(isIdea);
  const ordered = visible.filter(idea => isRank(idea.rank)).sort(compareRank);
  // Donation requests live on their own board; match them to ideas on this board.
  const requestsResponse = await env.BOARD.getByName("my-ideas-requests").fetch(new Request(endpoint));
  const requestTasks: Idea[] = requestsResponse.ok ? ((await requestsResponse.json()) as { tasks: Idea[] }).tasks : [];
  const donationRequests: DonationRequest[] = requestTasks
    .filter(idea => idea.title === donationRequestTitle && idea.notes?.startsWith("{"))
    .flatMap(idea => {
      try {
        const data = JSON.parse(idea.notes) as { ideaId: string; note: string; created: number };
        const target = ordered.find(task => task.id === data.ideaId);
        return target ? [{ idea: target, note: data.note, created: data.created, requestId: idea.id }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.created - b.created);
  const choices = (selected: string) => categories.map(category =>
    `<option value="${escapeHtml(category.id)}"${category.id === selected ? " selected" : ""}>${escapeHtml(category.name)}</option>`
  ).join("");
  const customCategories = categories.filter(category => category.id.startsWith("category-"));
  const categoryName = (idea: Idea) => categories.find(category => category.id === (idea.kind ?? "idea"))?.name ?? "Ideas";
  const fields = (title = "", notes = "", kind = "idea") => `
    <label>Category <select name="kind">${choices(kind)}</select></label>
    <label>Title <input name="title" value="${escapeHtml(title)}" required maxlength="200"></label>
    <label>Notes <textarea name="notes" maxlength="8000">${escapeHtml(notes)}</textarea></label>`;
  const card = (idea: Idea) => `<article class="card">
    <p class="category">${escapeHtml(categoryName(idea))}</p>
    ${isOwner ? `<form method="post" action="/my-ideas">
      <input type="hidden" name="id" value="${escapeHtml(idea.id)}">
      ${fields(idea.title, idea.notes, idea.kind ?? "idea")}
      <div class="actions">
        <button name="action" value="patch">Save idea</button>
        <button name="action" value="delete" formnovalidate>Delete idea</button>
        <button name="action" value="promote" formnovalidate>Move up</button>
      </div>
    </form>` : `<h2>${escapeHtml(idea.title)}</h2>${idea.notes ? `<p>${escapeHtml(idea.notes)}</p>` : ""}
    <div class="actions">
      <a class="button" href="${donationLink}" target="_blank" rel="noopener">Donate to move up</a>
    </div>
    <form method="post" action="/my-ideas">
      <input type="hidden" name="id" value="${escapeHtml(idea.id)}">
      <label>Note for the owner <input name="note" maxlength="200" placeholder="Optional: who donated, why"></label>
      <button name="action" value="donate-request">I donated — move this up</button>
    </form>`}
  </article>`;
  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>My Ideas · Progress</title>
${styles}
<main>
  <nav><a href="/">Progress</a>${account
    ? `<form action="/my-ideas/passkey/sign-out" method="post"><button>Sign out</button></form>`
    : `<button type="button" data-open="signin">Sign in with a passkey</button>`}</nav>
  <h1>My Ideas</h1>
  <p class="intro">An open place for ideas and plans. Anyone can add an idea; it joins at the bottom. A donation moves an idea one step higher.</p>
  ${isOwner ? `<p class="banner">You manage this board: edit, delete, and move ideas freely. Donation requests from visitors appear below.</p>` : ""}
  <div class="actions">
    <a class="button primary" href="#add">Add idea</a>
    ${isOwner ? `<a class="button" href="#categories">Manage categories</a>` : ""}
  </div>
  <div class="grid">
    <section class="card" id="add">
      <h2>New idea</h2>
      <form method="post" action="/my-ideas">
        ${fields()}
        <button class="primary" name="action" value="create">Save new idea</button>
      </form>
    </section>
    ${isOwner ? `<section class="card" id="categories">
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
    </section>` : ""}
  </div>
  ${isOwner && donationRequests.length ? `<section class="card pending" id="pending" style="margin-top:1.2rem">
    <h2>Donation requests</h2>
    ${donationRequests.map(donation => `<form method="post" action="/my-ideas" style="margin-bottom:.8rem">
      <input type="hidden" name="id" value="${escapeHtml(donation.idea.id)}">
      <input type="hidden" name="requestId" value="${escapeHtml(donation.requestId)}">
      <p>Move <strong>${escapeHtml(donation.idea.title)}</strong> up — ${escapeHtml(donation.note || "an anonymous visitor")} says they donated.</p>
      <button class="primary" name="action" value="donate-confirm">Confirm donation</button>
    </form>`).join("")}
  </section>` : ""}
  <div class="cards">
  ${ordered.map(card).join("")}
  </div>
  <p id="status" class="notice" role="status"></p>
</main>
<script type="module">
  // The board is open to everyone; the passkey flow only establishes the owner session.
  const status = document.querySelector("#status");
  const signIn = document.querySelector("[data-open=signin]");
  if (signIn) signIn.addEventListener("click", async () => {
    signIn.disabled = true;
    status.textContent = "Complete the passkey prompt to sign in.";
    try {
      const start = await fetch("/my-ideas/passkey/options?action=sign-in", { method: "POST" });
      if (!start.ok) throw new Error();
      let { id, options } = await start.json();
      let credential;
      try {
        credential = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
        if (!credential) throw new DOMException("", "NotAllowedError");
      } catch (error) {
        if (error.name === "NotAllowedError") {
          const created = await fetch("/my-ideas/passkey/options?action=create", { method: "POST" });
          if (!created.ok) throw new Error();
          const creation = await created.json();
          id = creation.id;
          credential = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(creation.options) });
        } else throw error;
      }
      const result = await fetch("/my-ideas/passkey/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, credential: credential.toJSON() })
      });
      if (!result.ok) throw new Error();
      location.reload();
    } catch {
      status.textContent = "Sign-in did not complete. You can try again.";
    } finally {
      signIn.disabled = false;
    }
  });
</script>
</html>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}