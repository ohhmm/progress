import { passkeyRequest } from "./passkeys.ts";
export { Passkeys } from "./passkeys.ts";
import { ideasOwner } from "./passkeys.ts";
import { myIdeas } from "./my-ideas.ts";
import { isRank } from "./rank.js";
import { DurableObject } from "cloudflare:workers";
import { stripeWebhook, stripeCheckout } from "./stripe.ts";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/" && (request.method === "GET" || request.method === "HEAD")) {
      return env.ASSETS.fetch(new Request(new URL("/landing.html", url), { method: request.method }));
    }
    if (url.pathname.startsWith("/my-ideas/passkey/")) return passkeyRequest(request, env.PASSKEYS);
    if (url.pathname === "/my-ideas/stripe/webhook") return stripeWebhook(request, env);
    if (url.pathname === "/api/checkout") return stripeCheckout(request, env);
    if (url.pathname === "/my-ideas") {
      try {
        return await myIdeas(request, env);
      } catch (error) {
        console.error("My Ideas storage failed", error);
        return new Response("My Ideas is temporarily unavailable.", { status: 503, headers: { "Cache-Control": "no-store" } });
      }
    }
    const openingBoard = ["/board", "/index.html"].includes(url.pathname) && (request.method === "GET" || request.method === "HEAD");
    if (openingBoard) {
      const response = await env.ASSETS.fetch(new Request(new URL("/index.html", url), { method: request.method }));
      const board = new Response(response.body, response);
      board.headers.set("Cache-Control", "no-store");
      return board;
    }
    if (!["/api/tasks", "/api/board", "/api/categories", "/api/edits"].includes(url.pathname)) return env.ASSETS.fetch(request);
    // The board reads openly; only the owner (first passkey account) may write directly.
    // Non-owner writes go through /api/edits + /api/checkout (donation), not here.
    if (request.method === "POST") {
      if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403 });
      if (url.pathname === "/api/edits") {
        // Donation path: anyone may queue an edit; the webhook applies it after payment.
        return serveBoard(request, env);
      }
      if (!await ideasOwner(request, env.PASSKEYS)) {
        return new Response("Sign in with a passkey to edit the board.", { status: 401, headers: { "Cache-Control": "no-store" } });
      }
    }
    return serveBoard(request, env);
  }
};

async function serveBoard(request, env) {
  try {
    return await env.BOARD.getByName("taskflow").fetch(request);
  } catch (error) {
    console.error("Board storage failed", error);
    return Response.json({ error: "Board storage unavailable" }, { status: 503 });
  }
}

export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, data TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, destination TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS pending_edits (id TEXT PRIMARY KEY, operations TEXT, created INTEGER, consumed INTEGER)");
    this.sql.exec("INSERT OR IGNORE INTO categories (id, name) VALUES ('idea','Ideas'), ('goal','Goals'), ('task','Tasks')");
  }

  categories() {
    return this.sql.exec("SELECT id, name FROM categories WHERE destination IS NULL ORDER BY rowid").toArray();
  }

  // Validate a board operation batch; returns an error Response or null when valid.
  static validateOperations(operations) {
    const fields = new Set(["kind", "rank", "parentId", "title", "notes", "tag", "priority", "due", "status", "created", "completedAt"]);
    if (!Array.isArray(operations) || operations.length > 1000 || operations.some(op =>
      !op || typeof op.id !== "string" || typeof op.taskId !== "string" ||
      !["create", "seed", "patch", "delete"].includes(op.type) ||
      (op.type !== "delete" && (!op.patch || typeof op.patch !== "object" || Array.isArray(op.patch) ||
        Object.entries(op.patch).some(([key, value]) => !fields.has(key) ||
          (["created", "completedAt"].includes(key) ? value !== null && !Number.isSafeInteger(value) : typeof value !== "string")) ||
        ("rank" in op.patch && !isRank(op.patch.rank)) ||
        ("kind" in op.patch && !/^(?:idea|goal|task|category-[0-9a-f-]{36})$/.test(op.patch.kind)) ||
        ("status" in op.patch && !["backlog", "doing", "done"].includes(op.patch.status)) ||
        ("priority" in op.patch && !["high", "medium", "low"].includes(op.patch.priority)) ||
        (["create", "seed"].includes(op.type) && !op.patch.title))))) {
      return new Response("Invalid operations", { status: 400 });
    }
    return null;
  }

  // Apply a validated operation batch inside one transaction (shared by the API and the donation webhook).
  applyOperations(operations) {
    this.ctx.storage.transactionSync(() => {
      const destinations = new Map(this.sql.exec("SELECT id, destination FROM categories").toArray()
        .map(({ id, destination }) => [id, destination]));
      const fallback = this.categories()[0].id;
      const changedLinks = new Set();
      for (const op of operations) {
        if (this.sql.exec("SELECT id FROM receipts WHERE id = ?", op.id).toArray().length) continue;
        const row = this.sql.exec("SELECT data FROM tasks WHERE id = ?", op.taskId).toArray()[0];
        if (op.type === "delete") {
          changedLinks.add(op.taskId);
          this.sql.exec("INSERT INTO tasks VALUES (?, NULL) ON CONFLICT(id) DO UPDATE SET data = NULL", op.taskId);
        } else if ((!row && ["create", "seed"].includes(op.type)) || (row?.data && op.type === "patch")) {
          const previous = row?.data ? JSON.parse(row.data) : {};
          const task = { ...previous, ...op.patch, id: op.taskId };
          let kind = task.kind ?? "task";
          while (destinations.get(kind)) kind = destinations.get(kind);
          if (!destinations.has(kind)) kind = fallback;
          if (kind === "task") delete task.kind;
          else task.kind = kind;
          if (task.parentId !== previous.parentId || (row?.data && task.kind !== previous.kind)) changedLinks.add(op.taskId);
          this.sql.exec("INSERT INTO tasks VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data", op.taskId, JSON.stringify(task));
        }
        this.sql.exec("INSERT INTO receipts VALUES (?)", op.id);
      }
      for (const id of changedLinks) this.pruneParentLinks(id);
      for (const id of changedLinks) this.pruneParentCycle(id);
    });
  }

  // Store a non-owner edit for application after a successful donation.
  storePendingEdit(operations) {
    const id = crypto.randomUUID();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO pending_edits (id, operations, created, consumed) VALUES (?, ?, ?, 0)",
        id, JSON.stringify(operations), Date.now());
    });
    return id;
  }

  // Apply and consume a pending edit by id; returns false when unknown or already consumed.
  consumePendingEdit(id) {
    let applied = false;
    this.ctx.storage.transactionSync(() => {
      const row = this.sql.exec("SELECT operations, consumed FROM pending_edits WHERE id = ?", id).toArray()[0];
      if (!row || row.consumed) return;
      this.applyOperations(JSON.parse(row.operations));
      this.sql.exec("UPDATE pending_edits SET consumed = 1 WHERE id = ?", id);
      applied = true;
    });
    return applied;
  }

  pruneParentLinks(id) {
    const scope = id === undefined ? "" : "AND (child.id = ? OR json_extract(child.data, '$.parentId') = ?)";
    const bindings = id === undefined ? [] : [id, id];
    this.sql.exec(`
      UPDATE tasks AS child SET data = json_remove(child.data, '$.parentId')
      WHERE child.data IS NOT NULL AND json_extract(child.data, '$.parentId') <> '' ${scope}
      AND NOT EXISTS (
        SELECT 1 FROM tasks AS parent
        WHERE parent.id = json_extract(child.data, '$.parentId') AND parent.data IS NOT NULL
          AND COALESCE(json_extract(parent.data, '$.kind'), 'task') <>
              COALESCE(json_extract(child.data, '$.kind'), 'task')
      )
    `, ...bindings);
  }

  pruneParentCycle(id) {
    this.sql.exec(`
      WITH RECURSIVE ancestors(id) AS (
        SELECT json_extract(data, '$.parentId') FROM tasks WHERE id = ?
        UNION
        SELECT json_extract(tasks.data, '$.parentId') FROM tasks JOIN ancestors ON tasks.id = ancestors.id
      )
      UPDATE tasks SET data = json_remove(data, '$.parentId') WHERE id = ?
      AND EXISTS (SELECT 1 FROM ancestors WHERE id = ?)
    `, id, id, id);
  }

  async changeCategory(request) {
    let change;
    try {
      const text = await request.text();
      if (text.length > 4096) return new Response("Request too large", { status: 413 });
      change = JSON.parse(text);
    } catch {
      return new Response("Invalid category request", { status: 400 });
    }
    if (!change || typeof change.id !== "string") return new Response("Invalid category", { status: 400 });
    return this.ctx.storage.transactionSync(() => {
      if (change.type === "create") {
        const name = typeof change.name === "string" ? change.name.trim() : "";
        if (!/^category-[0-9a-f-]{36}$/.test(change.id) || !name || name.length > 60) {
          return new Response("Enter a category name of up to 60 characters.", { status: 400 });
        }
        const existing = this.sql.exec("SELECT name, destination FROM categories WHERE id = ?", change.id).toArray()[0];
        if (existing) {
          return existing.name === name && existing.destination === null
            ? new Response(null, { status: 204 })
            : new Response("This category ID has already been used.", { status: 409 });
        }
        if (this.categories().some((category) => category.name.toLowerCase() === name.toLowerCase())) {
          return new Response("A category already has that name.", { status: 409 });
        }
        this.sql.exec("INSERT INTO categories (id, name) VALUES (?, ?)", change.id, name);
      } else if (change.type === "delete" && typeof change.destination === "string" && change.id !== change.destination) {
        const active = this.categories();
        if (!active.some(({ id }) => id === change.id)) return new Response(null, { status: 204 });
        if (!active.some(({ id }) => id === change.destination)) {
          return new Response("Choose an existing category for its items.", { status: 409 });
        }
        this.sql.exec("UPDATE categories SET destination = ? WHERE id = ?", change.destination, change.id);
        this.sql.exec(
          "UPDATE tasks SET data = CASE WHEN ? = 'task' THEN json_remove(data, '$.kind') ELSE json_set(data, '$.kind', ?) END WHERE data IS NOT NULL AND COALESCE(json_extract(data, '$.kind'), 'task') = ?",
          change.destination, change.destination, change.id
        );
        this.pruneParentLinks();
      } else {
        return new Response("Invalid category request", { status: 400 });
      }
      return new Response(null, { status: 204 });
    });
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/categories") {
      if (request.method === "POST") return this.changeCategory(request);
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }
    if (path === "/api/edits") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
      const text = await request.text();
      if (text.length > 1000000) return new Response("Request too large", { status: 413 });
      let operations;
      try {
        operations = JSON.parse(text);
      } catch {
        return new Response("Invalid JSON", { status: 400 });
      }
      const invalid = Board.validateOperations(operations);
      if (invalid) return invalid;
      return Response.json({ editId: this.storePendingEdit(operations) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (path === "/api/pending-edits") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
      let body;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return new Response("Invalid JSON", { status: 400 });
      }
      if (typeof body.editId !== "string" || !/^[a-f0-9-]{36}$/.test(body.editId)) {
        return new Response("Invalid edit id", { status: 400 });
      }
      return new Response(null, { status: this.consumePendingEdit(body.editId) ? 204 : 404 });
    }
    if (request.method === "POST") {
      const text = await request.text();
      if (text.length > 1000000) return new Response("Request too large", { status: 413 });
      let operations;
      try {
        operations = JSON.parse(text);
      } catch {
        return new Response("Invalid JSON", { status: 400 });
      }
      const invalid = Board.validateOperations(operations);
      if (invalid) return invalid;
      this.applyOperations(operations);
    } else if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
    }
    const tasks = this.sql.exec("SELECT data FROM tasks WHERE data IS NOT NULL ORDER BY json_extract(data, '$.created') DESC, id").toArray().map(row => JSON.parse(row.data));
    const data = path === "/api/tasks" ? tasks : { tasks, categories: this.categories() };
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  }
}
