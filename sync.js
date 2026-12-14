"use strict";

const TaskSync = (() => {
  const prefix = "taskflow:pending:";
  const migratedKey = "taskflow:shared:v1";
  let previous = [];
  let busy = false;
  let started = false;
  let userWrite = false;
  let storage;
  let status;
  let apply;
  let timer;
  let savingTimer;
  let sequence = 0;
  let boardMode = false;

  function pending() {
    return Object.keys(storage).filter(key => key.startsWith(prefix)).sort()
      .map(key => ({ key, operation: JSON.parse(storage.getItem(key)) }));
  }

  function enqueue(type, taskId, patch) {
    const id = crypto.randomUUID();
    sequence = Math.max(Date.now() * 1000, sequence + 1);
    const key = prefix + sequence.toString().padStart(20, "0") + ":" + id;
    storage.setItem(key, JSON.stringify({ id, type, taskId, patch }));
  }

  function overlay(tasks, entries) {
    const byId = new Map(tasks.map(task => [task.id, task]));
    for (const { operation: op } of entries) {
      if (op.type === "delete") byId.delete(op.taskId);
      else if (op.type === "patch" && byId.has(op.taskId)) {
        byId.set(op.taskId, { ...byId.get(op.taskId), ...op.patch });
      } else if (["create", "seed"].includes(op.type) && !byId.has(op.taskId)) {
        byId.set(op.taskId, { ...op.patch, id: op.taskId });
      }
    }
    return [...byId.values()];
  }

  function remember(tasks) {
    previous = JSON.parse(JSON.stringify(tasks));
  }

  function showPending() {
    if (status.dataset.state === "error") return;
    status.dataset.state = "pending";
    if (savingTimer !== undefined || status.textContent) return;
    savingTimer = setTimeout(() => {
      savingTimer = undefined;
      status.textContent = "Saving...";
    }, 500);
  }

  function stopSaving() {
    clearTimeout(savingTimer);
    savingTimer = undefined;
  }

  async function sync() {
    if (!started || busy) return;
    busy = true;
    clearTimeout(timer);
    try {
      const entries = pending().slice(0, 1000);
      if (entries.length) showPending();
      const options = { cache: "no-store", signal: AbortSignal.timeout(15000) };
      if (entries.length) {
        options.method = "POST";
        options.headers = { "Content-Type": "application/json" };
        options.body = JSON.stringify(entries.map(entry => entry.operation));
      }
      const response = await fetch(boardMode ? "/api/board" : "/api/tasks", options);
      // A user write without the owner session is offered as a donation: queue the edit,
      // start Stripe Checkout, and return to the board after payment. The webhook applies it.
      if ((response.status === 401 || response.status === 403) && userWrite && entries.length) {
        await donate(entries.map(entry => entry.operation));
        return;
      }
      if (!response.ok) throw new Error("Sync failed");
      const payload = await response.json();
      const tasks = boardMode ? payload.tasks : payload;
      if (!Array.isArray(tasks) || (boardMode && !Array.isArray(payload.categories))) throw new Error("Invalid board response");
      for (const entry of entries) storage.removeItem(entry.key);
      const remaining = pending();
      const merged = overlay(tasks, remaining);
      const changed = JSON.stringify(merged) !== JSON.stringify(previous);
      remember(merged);
      if (changed || boardMode) apply(merged, payload.categories, changed);
      if (remaining.length) showPending();
      else {
        stopSaving();
        status.textContent = "";
        status.dataset.state = "saved";
      }
    } catch (_error) {
      stopSaving();
      status.textContent = "Sync unavailable — retrying. Keep this browser’s data to preserve unsent changes.";
      status.dataset.state = "error";
    } finally {
      busy = false;
      timer = setTimeout(sync, 3000);
    }
  }

  // Queue the pending edits for a donation and send the user to Stripe Checkout.
  async function donate(operations) {
    try {
      const queued = await fetch("/api/edits", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(operations)
      });
      if (!queued.ok) throw new Error("Edit queue failed");
      const { editId } = await queued.json();
      const checkout = await fetch("/api/checkout", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ editId })
      });
      if (!checkout.ok) throw new Error("Checkout failed");
      const { url } = await checkout.json();
      // Leave the operations queued; the webhook applies them after payment and the
      // next sync reconciles the board. Redirect to Stripe to complete the donation.
      window.location.assign(url);
    } catch (_error) {
      stopSaving();
      status.textContent = "Donation is unavailable right now. Your changes stay saved in this browser.";
      status.dataset.state = "error";
    }
  }

  return {
    refresh() {
      return sync();
    },
    start(tasks, onTasks, node, includeCategories = false) {
      boardMode = includeCategories;
      status = node;
      apply = onTasks;
      remember(tasks);
      try {
        storage = window.localStorage;
        const probe = prefix + "probe";
        storage.setItem(probe, "1");
        storage.removeItem(probe);
        if (!storage.getItem(migratedKey)) {
          storage.setItem("taskflow:legacy:v1", JSON.stringify(tasks));
          for (const task of tasks) {
            const { id, ...patch } = task;
            enqueue("seed", id, patch);
          }
          storage.setItem(migratedKey, "1");
        }
        started = true;
        window.addEventListener("online", sync);
        window.addEventListener("focus", sync);
        window.addEventListener("storage", event => {
          if (event.key?.startsWith(prefix)) sync();
        });
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") sync();
        });
        sync();
      } catch (_error) {
        status.textContent = "Enable browser storage to save and sync changes.";
        status.dataset.state = "error";
      }
    },
    save(tasks) {
      if (!started) return;
      userWrite = true;
      try {
        const old = new Map(previous.map(task => [task.id, task]));
        for (const task of tasks) {
          const before = old.get(task.id);
          const patch = Object.fromEntries(Object.entries(task).filter(([key, value]) =>
            key !== "id" && (!before || before[key] !== value)));
          if (!before || Object.keys(patch).length) enqueue(before ? "patch" : "create", task.id, patch);
          old.delete(task.id);
        }
        for (const id of old.keys()) enqueue("delete", id);
        remember(tasks);
        if (pending().length) {
          showPending();
          clearTimeout(timer);
          timer = setTimeout(sync, 0);
        }
      } catch (_error) {
        stopSaving();
        status.textContent = "Could not queue changes. Free browser storage and retry.";
        status.dataset.state = "error";
      }
    }
  };
})();
