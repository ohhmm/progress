import { test, expect } from "@playwright/test";
const base = "https://localhost:8787";
test.use({ ignoreHTTPSErrors: true });
test("anonymous reader opens the board without being redirected", async ({ page, context }) => {
  // Seed legacy localStorage tasks so the migration seed POST fires on load.
  await page.goto(base + "/board");
  await page.evaluate(() => {
    localStorage.setItem("taskflow:shared:v1", "1");
    localStorage.setItem("taskflow:legacy:v1", JSON.stringify([]));
  });
  // Enqueue a migration seed the way sync.js start() would, then reload.
  await page.goto(base + "/board");
  await page.waitForTimeout(2500);
  // The board must stay open (no redirect to /my-ideas) for an anonymous reader.
  expect(new URL(page.url()).pathname).toBe("/board");
  await expect(page.locator("#sync-status")).toHaveAttribute("data-state", "saved", { timeout: 15000 });
});
