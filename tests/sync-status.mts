import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const source = readFileSync(new URL("../sync.js", import.meta.url), "utf8");
const flush = () => new Promise(resolve => setImmediate(resolve));

function client() {
  let now = 0;
  let id = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const writes: string[] = [];
  const status = {
    dataset: {} as Record<string, string>,
    get textContent() { return writes.at(-1) ?? ""; },
    set textContent(value: string) { writes.push(value); }
  };
  const storage = { "taskflow:shared:v1": "1" } as Record<string, unknown>;
  Object.defineProperties(storage, {
    getItem: { value: (key: string) => storage[key] ?? null },
    setItem: { value: (key: string, value: string) => { storage[key] = value; } },
    removeItem: { value: (key: string) => { delete storage[key]; } }
  });
  const requests: { resolve: (response: Response) => void; reject: (error: Error) => void }[] = [];
  const context = vm.createContext({
    crypto: { randomUUID }, AbortSignal,
    window: { localStorage: storage, addEventListener() {} },
    document: { addEventListener() {} },
    setTimeout(callback: () => void, delay: number) {
      timers.set(++id, { at: now + delay, callback });
      return id;
    },
    clearTimeout(timer: number) { timers.delete(timer); },
    fetch() { return new Promise((resolve, reject) => requests.push({ resolve, reject })); }
  });
  vm.runInContext(source + "\nglobalThis.sync = TaskSync;", context);
  context.sync.start([], () => {}, status);
  return {
    status, writes,
    save(tasks: unknown[]) { context.sync.save(tasks); },
    refresh() { return context.sync.refresh(); },
    async respond(tasks: unknown[] = []) {
      assert.ok(requests.length, "Expected a request");
      requests.shift()!.resolve(Response.json(tasks));
      await flush();
    },
    async fail() {
      requests.shift()!.reject(new Error("Offline"));
      await flush();
    },
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].callback();
        await flush();
      }
      now = target;
    }
  };
}

const idea = { id: randomUUID(), title: "Quiet saving" };

test("fast saves and background polls show no status text", async () => {
  const c = client();
  await c.respond();
  c.save([idea]);
  await c.advance(0);
  await c.respond([idea]);
  await c.advance(3000);
  await c.advance(1000);
  assert.equal(c.status.textContent, "");
  await c.respond([idea]);
  assert.equal(c.status.dataset.state, "saved");
  assert.ok(c.writes.every(text => text === ""), JSON.stringify(c.writes));
});

test("saving appears after 500ms, survives further edits, and clears on completion", async () => {
  const c = client();
  await c.respond();
  c.save([idea]);
  await c.advance(499);
  assert.equal(c.status.textContent, "");
  c.save([{ ...idea, title: "Still saving" }]);
  await c.advance(1);
  assert.equal(c.status.textContent, "Saving...");
  await c.respond([idea]);
  assert.equal(c.status.textContent, "Saving...");
  await c.advance(3000);
  await c.respond([{ ...idea, title: "Still saving" }]);
  assert.equal(c.status.textContent, "");
  assert.equal(c.status.dataset.state, "saved");
});

test("a fast save cancels its delayed label and failures remain visible until recovery", async () => {
  const c = client();
  await c.respond();
  c.save([idea]);
  await c.advance(0);
  await c.respond([idea]);
  await c.advance(500);
  assert.equal(c.status.textContent, "");
  c.save([{ ...idea, title: "Offline" }]);
  await c.advance(0);
  await c.fail();
  assert.equal(c.status.dataset.state, "error");
  await c.advance(500);
  assert.match(c.status.textContent, /Sync unavailable/);
  await c.advance(2500);
  await c.respond([{ ...idea, title: "Offline" }]);
  assert.equal(c.status.textContent, "");
});
