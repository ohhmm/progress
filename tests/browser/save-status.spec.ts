import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test, expect } from "@playwright/test";

const base = process.env.BASE || "https://localhost:8787";
const ownerState = "/tmp/owner-state.json";
test.use({ ignoreHTTPSErrors: ["127.0.0.1", "localhost"].includes(new URL(base).hostname) });

// The board is open to read; writes need the owner passkey session. Reuse the owner session
// established by an earlier test when available; otherwise sign in with a virtual authenticator
// and persist the session so later tests can reuse it.
async function openBoardAsOwner(page: import("@playwright/test").Page, context: import("@playwright/test").BrowserContext) {
  if (existsSync(ownerState)) {
    await context.addCookies(JSON.parse(readFileSync(ownerState, "utf8")).cookies);
    await page.goto(base + "/board");
    return;
  }
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true
    }
  });
  await page.goto(base + "/my-ideas");
  await page.evaluate(() => {
    navigator.credentials.get = async () => { throw new DOMException("No passkey", "NotAllowedError"); };
  });
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
  // Persist the session when this account owns the board so later tests can reuse it.
  if (await page.locator(".banner").count() > 0) {
    writeFileSync(ownerState, JSON.stringify(await context.storageState()));
  }
  await page.goto(base + "/board");
}

test("task and category saves stay silent until 500ms and clear without a saved label", async ({ page, context }) => {
  await openBoardAsOwner(page, context);
  // This test writes to the board, so it needs the owner session; skip if unavailable.
  const canWrite = await page.evaluate(async () => {
    const response = await fetch("/api/tasks", {
      method: "POST", headers: { Origin: location.origin, "Content-Type": "application/json" }, body: "[]"
    });
    return response.status !== 401;
  });
  test.skip(!canWrite, "No owner session available for board writes on this Worker.");
  const status = page.locator("#sync-status");
  await expect(status).toHaveAttribute("data-state", "saved");
  await expect(status).toHaveText("");
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await page.evaluate(() => {
    const node = document.querySelector("#sync-status")!;
    (window as any).statusWrites = [];
    new MutationObserver(() => (window as any).statusWrites.push(node.textContent)).observe(node, { childList: true });
  });
  let release: () => void = () => {};
  let requested: Promise<void>;
  let taskStarted: () => void;
  requested = new Promise(resolve => { taskStarted = resolve; });
  await page.route("**/api/board", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const operations = route.request().postDataJSON();
    taskStarted();
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: { tasks: operations.map((op: any) => ({ id: op.taskId, ...op.patch })), categories: [
      { id: "idea", name: "Ideas" }, { id: "goal", name: "Goals" }, { id: "task", name: "Tasks" }
    ] } });
  });
  await page.locator("#idea-management").getByRole("button", { name: "Idea", exact: true }).click();
  await page.locator("#task-title").fill("Delayed save indicator");
  await page.locator('#task-form button[type="submit"]').click();
  await page.clock.runFor(1);
  await requested;
  await page.clock.runFor(498);
  await expect(status).toHaveText("");
  await page.clock.runFor(1);
  await expect(status).toHaveText("Saving...");
  release();
  await expect(status).toHaveAttribute("data-state", "saved");
  await expect(status).toHaveText("");
  expect(await page.evaluate(() => (window as any).statusWrites)).not.toContain("All changes saved");

  await page.getByRole("button", { name: "Edit categories" }).click();
  let categoryStarted: () => void;
  requested = new Promise(resolve => { categoryStarted = resolve; });
  await page.route("**/api/categories", async route => {
    categoryStarted();
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ status: 204 });
  });
  await page.locator("#new-category-name").fill("Delayed category");
  await page.locator("#add-category").click();
  await requested;
  await page.clock.runFor(499);
  await expect(page.locator("#category-status")).toBeHidden();
  await page.clock.runFor(1);
  await expect(page.locator("#category-status")).toHaveText("Saving...");
  await expect(page.locator("#category-status")).toBeVisible();
  release();
  await expect(page.locator("#category-status")).toBeHidden();
});