import { test, expect } from "@playwright/test";

const base = process.env.BASE || "https://localhost:8787";

test.use({ ignoreHTTPSErrors: ["127.0.0.1", "localhost"].includes(new URL(base).hostname) });

// The board is open: anyone can read and add ideas without a passkey. The passkey flow only
// establishes the owner session, so these tests cover the open list and the sign-in affordance.
test("the open board lists ideas and adds new ones without a passkey", async ({ page }) => {
  await page.goto(base + "/my-ideas");
  await expect(page.getByRole("heading", { name: "My Ideas" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
  // Anonymous visitors get no owner edit controls; they can only donate to move an idea up.
  await expect(page.getByRole("button", { name: "Save idea" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete idea" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Move up", exact: true })).toHaveCount(0);

  const title = "Open board idea " + Date.now();
  await page.locator("#add").getByLabel("Title").fill(title);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "load" }),
    page.getByRole("button", { name: "Save new idea" }).click()
  ]);
  // Anonymous cards render the title as a heading.
  await expect(page.locator(".cards").getByText(title, { exact: true })).toBeVisible();
});

test("the sign-in button starts the passkey flow and reports cancellation", async ({ page }) => {
  await page.goto(base + "/my-ideas");
  await page.evaluate(() => {
    navigator.credentials.get = async () => { throw new DOMException("Cancelled", "NotAllowedError"); };
    navigator.credentials.create = async () => { throw new DOMException("Cancelled", "NotAllowedError"); };
  });
  const actions: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/my-ideas/passkey/options") actions.push(url.searchParams.get("action")!);
  });
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(page.getByRole("status")).toContainText("Sign-in did not complete");
  // The board stays open and the sign-in button is retryable.
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeEnabled();
  expect(actions).toEqual(["sign-in", "create"]);
});

test("the My Ideas palette stays warm and neutral in light and dark modes", async ({ page }) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto(base + "/my-ideas");
    const palette = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      return Object.fromEntries(["paper", "ink", "muted", "card", "border", "accent"].map(name =>
        [name, root.getPropertyValue("--" + name).trim()]));
    });
    expect(palette.paper).toBe(colorScheme === "light" ? "#f7f3ed" : "#171a1f");
    expect(palette.accent).toBe("#b73f15");
    for (const color of Object.values(palette)) {
      const [red, green, blue] = color.slice(1).match(/../g)!.map(channel => parseInt(channel, 16));
      expect(green > red && green > blue, color).toBe(false);
    }
  }
});