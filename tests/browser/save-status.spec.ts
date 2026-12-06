import { test, expect } from "@playwright/test";

const base = process.env.BASE || "https://localhost:8787";
const password = process.env.BOARD_PASSWORD || "local-sync-test";
test.use({ ignoreHTTPSErrors: ["127.0.0.1", "localhost"].includes(new URL(base).hostname) });

test("task and category saves stay silent until 500ms and clear without a saved label", async ({ page }) => {
  await page.goto(base + "/board");
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Open board", exact: true }).click();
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

  await page.getByRole("button", { name: "Edit categories", exact: true }).click();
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
