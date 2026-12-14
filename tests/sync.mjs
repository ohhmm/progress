import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import { test } from "node:test";

const base = process.env.BASE || "http://127.0.0.1:8787";
const source = readFileSync(new URL("../sync.js", import.meta.url), "utf8");
const task = (id = randomUUID()) => ({ id, title: "Sync regression", status: "backlog", priority: "medium", notes: "", tag: "", due: "", created: Date.now(), completedAt: null });

// Server-backed sync runs against the live board; reads are open and writes need the owner
// passkey session, which a plain Node client cannot mint. These tests exercise the client's
// storage/queue behaviour with a fake server, so no authentication is required.
function fakeServer() {
  const tasks = new Map();
  return {
    tasks,
    handle(path, options) {
      if (path === "/api/tasks" && (!options.method || options.method === "GET")) {
        return Response.json([...tasks.values()], { headers: { "Cache-Control": "no-store" } });
      }
      if (path === "/api/tasks" && options.method === "POST") {
        if (options.headers?.Origin !== base) return new Response("Forbidden", { status: 403 });
        const operations = JSON.parse(options.body ?? "[]");
        for (const op of operations) {
          if (op.type === "delete") tasks.delete(op.taskId);
          else if (["create", "seed", "patch"].includes(op.type)) {
            tasks.set(op.taskId, { ...(tasks.get(op.taskId) ?? {}), ...op.patch, id: op.taskId });
          }
        }
        return Response.json([...tasks.values()], { headers: { "Cache-Control": "no-store" } });
      }
      return new Response("Not found", { status: 404 });
    }
  };
}

function browser(initial = [], storage = {}, server = fakeServer()) {
  if (!storage.getItem) Object.defineProperties(storage, {
    getItem: { value(key) { return this[key] ?? null; } },
    setItem: { value(key, value) { this[key] = String(value); } },
    removeItem: { value(key) { delete this[key]; } }
  });
  const events = {};
  const timers = new Map();
  const status = { textContent: "", dataset: {} };
  let tasks = structuredClone(initial);
  let offline = false;
  let timerId = 0;
  const context = vm.createContext({
    crypto: { randomUUID }, AbortSignal, console,
    window: { localStorage: storage, addEventListener(name, fn) { events[name] = fn; }, location: { assign() {} } },
    document: { visibilityState: "visible", addEventListener(name, fn) { events[name] = fn; } },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    async fetch(path, options) {
      if (offline) throw new Error("offline");
      return server.handle(path, { ...options, headers: { ...options.headers, Origin: base } });
    }
  });
  vm.runInContext(source + "\nglobalThis.sync = TaskSync;", context);
  context.sync.start(initial, value => { tasks = JSON.parse(JSON.stringify(value)); }, status);
  return {
    storage, status, get tasks() { return tasks; },
    set offline(value) { offline = value; },
    save(value) { tasks = structuredClone(value); context.sync.save(tasks); },
    async settle() {
      const end = Date.now() + 10000;
      while (!timers.size && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
      assert.ok(timers.size, status.textContent);
    },
    async refresh() {
      timers.clear();
      await events.focus();
      await this.settle();
    }
  };
}

test("task moves survive independent devices, refresh, offline reload, retries and deletes", async () => {
  const server = fakeServer();
  const original = task();
  server.tasks.set(original.id, original);
  const a = browser([original], {}, server);
  await a.settle();
  const b = browser([], {}, server);
  await b.settle();
  assert.equal(b.tasks.find(t => t.id === original.id).status, "backlog");

  // Different fields edited from stale snapshots must both survive.
  a.save(a.tasks.map(t => t.id === original.id ? { ...t, status: "doing" } : t));
  b.save(b.tasks.map(t => t.id === original.id ? { ...t, notes: "Written on iPhone" } : t));
  await a.refresh();
  await b.refresh();
  await a.refresh();
  assert.equal(a.tasks.find(t => t.id === original.id).notes, "Written on iPhone");
  const reloaded = browser([], {}, server);
  await reloaded.settle();
  assert.equal(reloaded.tasks.find(t => t.id === original.id).status, "doing");

  a.offline = true;
  a.save(a.tasks.map(t => t.id === original.id ? { ...t, status: "done", completedAt: Date.now() } : t));
  await a.refresh();
  assert.equal(a.status.dataset.state, "error");
  assert.ok(Object.keys(a.storage).some(key => key.startsWith("taskflow:pending:")));
  const recovered = browser(a.tasks, a.storage, server);
  await recovered.settle();
  await b.refresh();
  assert.equal(b.tasks.find(t => t.id === original.id).status, "done");
  assert.equal(recovered.status.textContent, "");
  assert.equal(recovered.status.dataset.state, "saved");
});

test("operation ordering and idempotence preserve quick create/move/delete actions", async () => {
  const server = fakeServer();
  const a = browser([], {}, server);
  await a.settle();
  const created = task();
  a.save([...a.tasks, created]);
  a.save(a.tasks.map(t => t.id === created.id ? { ...t, status: "done" } : t));
  await a.refresh();
  assert.equal(server.tasks.get(created.id).status, "done");
  a.save(a.tasks.filter(t => t.id !== created.id));
  await a.refresh();
  assert.equal(server.tasks.has(created.id), false);
});

test("an unauthorized write queues a donation edit and starts Stripe checkout", async () => {
  const redirects = [];
  const queued = [];
  const storage = {};
  if (!storage.getItem) Object.defineProperties(storage, {
    getItem: { value(key) { return this[key] ?? null; } },
    setItem: { value(key, value) { this[key] = String(value); } },
    removeItem: { value(key) { delete this[key]; } }
  });
  const events = {};
  const timers = new Map();
  const status = { textContent: "", dataset: {} };
  let timerId = 0;
  const context = vm.createContext({
    crypto: { randomUUID }, AbortSignal, console,
    window: { localStorage: storage, addEventListener(name, fn) { events[name] = fn; }, location: { assign(url) { redirects.push(url); } } },
    document: { visibilityState: "visible", addEventListener(name, fn) { events[name] = fn; } },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    async fetch(path, options) {
      // Board reads succeed; board writes are rejected without a passkey session; the donation path is accepted.
      if (path === "/api/edits") {
        queued.push(JSON.parse(options.body));
        return Response.json({ editId: randomUUID() });
      }
      if (path === "/api/checkout") return Response.json({ url: "https://checkout.stripe.com/test" });
      if (options.method && options.method !== "GET") {
        return new Response("Sign in with a passkey to edit the board.", { status: 401 });
      }
      return Response.json([]);
    }
  });
  vm.runInContext(source + "\nglobalThis.sync = TaskSync;", context);
  context.sync.start([], () => {}, status);
  // Let the initial read settle before queueing a write, so the busy guard does not swallow it.
  await new Promise(resolve => setImmediate(resolve));
  context.sync.save([task()]);
  await events.focus();
  // The edit was queued for donation and the user was sent to Stripe Checkout.
  assert.equal(queued.length, 1);
  assert.deepEqual(redirects, ["https://checkout.stripe.com/test"]);
});