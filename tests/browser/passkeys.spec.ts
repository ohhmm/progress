import { test, expect } from "@playwright/test";

const base = process.env.BASE || "https://localhost:8787";

test.use({ ignoreHTTPSErrors: ["127.0.0.1", "localhost"].includes(new URL(base).hostname) });

test("an edit checks the session and opens native passkey creation, then sign-in returns to the same board", async ({ page, context }) => {
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true
    }
  });
  await page.goto(base + "/my-ideas");
  // Model the browser reporting no existing passkey on a first visit.
  await page.evaluate(() => {
    navigator.credentials.get = async () => { throw new DOMException("No passkey", "NotAllowedError"); };
  });
  const actions: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/my-ideas/passkey/session") actions.push("session");
    if (url.pathname === "/my-ideas/passkey/options") actions.push(url.searchParams.get("action")!);
  });
  await expect(page.getByRole("button", { name: /passkey/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Add idea", exact: true }).click();
  await expect(page).toHaveURL(base + "/my-ideas#add");
  expect(actions).toEqual(["session", "sign-in", "create"]);
  await page.locator("#add").getByLabel("Title").fill("My seamless passkey idea");
  await page.getByRole("button", { name: "Save new idea" }).click();
  await expect(page.locator(".cards").getByLabel("Title")).toHaveValue("My seamless passkey idea");

  await context.clearCookies();
  await page.goto(base + "/my-ideas");
  actions.length = 0;
  await page.getByRole("button", { name: "Manage categories", exact: true }).click();
  await expect(page).toHaveURL(base + "/my-ideas#categories");
  expect(actions).toEqual(["session", "sign-in"]);
  await expect(page.locator(".cards").getByLabel("Title")).toHaveValue("My seamless passkey idea");
});

test("a session established in another tab resumes editing without a passkey prompt", async ({ page }) => {
  await page.goto(base + "/my-ideas");
  await page.route("**/my-ideas/passkey/session", route => route.fulfill({ status: 204 }));
  await page.route("**/my-ideas/passkey/options?*", () => { throw new Error("An active session must skip passkeys"); });
  // Stand in for the authenticated page another tab has unlocked.
  await page.route("**/my-ideas", route => route.fulfill({ contentType: "text/html", body: '<section id="add">Unlocked board</section>' }));
  await page.getByRole("button", { name: "Add idea", exact: true }).click();
  await expect(page).toHaveURL(base + "/my-ideas#add");
  await expect(page.locator("#add")).toHaveText("Unlocked board");
});

test("cancelled passkeys leave editing retryable with no login buttons or duplicate prompts", async ({ page }) => {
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
  await page.getByRole("button", { name: "Add idea", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Choose an edit action to try again");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /passkey/i })).toHaveCount(0);
  expect(actions).toEqual(["sign-in", "create"]);
  await page.getByRole("button", { name: "Manage categories", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Choose an edit action to try again");
  await expect.poll(() => actions.length).toBe(4);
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

test("a failed session check never starts passkey creation", async ({ page }) => {
  await page.goto(base + "/my-ideas");
  await page.route("**/my-ideas/passkey/session", route => route.fulfill({ status: 503 }));
  await page.route("**/my-ideas/passkey/options?*", () => { throw new Error("Session failures must not start passkeys"); });
  await page.getByRole("button", { name: "Add idea", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Choose an edit action to try again");
  await expect(page.getByRole("button", { name: "Add idea", exact: true })).toBeEnabled();
});
