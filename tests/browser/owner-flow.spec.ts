import { existsSync } from "node:fs";
import { test, expect } from "@playwright/test";

const base = process.env.BASE || "https://localhost:8787";

test.use({ ignoreHTTPSErrors: ["127.0.0.1", "localhost"].includes(new URL(base).hostname) });

async function createIdea(page: import("@playwright/test").Page, title: string) {
  await page.locator("#add").getByLabel("Title").fill(title);
  // Saving posts the form and reloads the page; wait for the reloaded list before asserting.
  await Promise.all([
    page.waitForNavigation({ waitUntil: "load" }),
    page.getByRole("button", { name: "Save new idea" }).click()
  ]);
  // Owner cards keep the title in an edit input; reader cards render it as a heading.
  const ownerInput = page.locator(".cards input[name=title]").nth(-1);
  await expect(ownerInput).toHaveValue(title);
}

// The page reloads itself after passkey verification; settle the navigation before asserting.
async function afterSignIn(page: import("@playwright/test").Page) {
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

async function signInWithNewPasskey(page: import("@playwright/test").Page, context: import("@playwright/test").BrowserContext) {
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
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await afterSignIn(page);
}

// The board owner is the first passkey account created on the origin. These tests run against a
// shared local Worker, so an earlier run may already have claimed ownership; the first test therefore
// establishes the owner session and later tests reuse it through storageState.
test("the first passkey account owns the board, adds ideas at the bottom, and moves them up", async ({ page, context }) => {
  await signInWithNewPasskey(page, context);
  const isOwner = await page.locator(".banner").count() > 0;
  test.skip(!isOwner, "A pre-existing owner claimed the board on this Worker.");
  await expect(page.locator(".banner")).toContainText("You manage this board");
  await expect(page.getByRole("link", { name: "Manage categories" })).toBeVisible();

  const suffix = Date.now();
  await createIdea(page, "Owner first idea " + suffix);
  await createIdea(page, "Owner second idea " + suffix);
  const titles = await page.locator(".cards input[name=title]").evaluateAll(inputs => inputs.map(input => input.value));
  expect(titles.slice(-2)).toEqual(["Owner first idea " + suffix, "Owner second idea " + suffix]);

  // The owner moves the second idea up without a donation.
  const secondCard = page.locator(".cards article").filter({ has: page.locator(`input[name=title][value="Owner second idea ${suffix}"]`) });
  await secondCard.getByRole("button", { name: "Move up" }).click();
  await expect(page.locator(".cards input[name=title]").evaluateAll(inputs => inputs.map(input => input.value))).resolves.toEqual([
    "Owner second idea " + suffix, "Owner first idea " + suffix,
  ]);

  // Persist the owner session so the donation test can confirm requests.
  await context.storageState({ path: "/tmp/owner-state.json" });
});

test("a reader asks for a donation-based move and the owner confirms it", async ({ browser }) => {
  // Reuse the owner session established by the previous test when available.
  const ownerState = existsSync("/tmp/owner-state.json") ? "/tmp/owner-state.json" : undefined;
  const ownerContext = await browser.newContext({
    ignoreHTTPSErrors: ["127.0.0.1", "localhost"].includes(new URL(base).hostname),
    ...(ownerState ? { storageState: ownerState } : {})
  });
  const owner = await ownerContext.newPage();
  await owner.goto(base + "/my-ideas");
  test.skip(await owner.locator(".banner").count() === 0, "No owner session available; run the owner test first on a clean Worker.");

  // A separate reader context requests a donation for the top idea.
  const readerContext = await browser.newContext({
    ignoreHTTPSErrors: ["127.0.0.1", "localhost"].includes(new URL(base).hostname)
  });
  const reader = await readerContext.newPage();
  await reader.goto(base + "/my-ideas");
  const ideaCount = await reader.locator(".cards article").count();
  test.skip(ideaCount === 0, "No ideas on the board to request a donation for.");

  const firstCard = reader.locator(".cards article").first();
  await firstCard.getByRole("button", { name: /I donated/ }).click();
  await expect(reader).toHaveURL(/#pending/);

  // The owner confirms the request, which moves the idea up and clears the request.
  await owner.goto(base + "/my-ideas");
  await expect(owner.locator("#pending")).toBeVisible();
  await owner.getByRole("button", { name: "Confirm donation" }).first().click();
  await expect(owner.locator("#pending")).toHaveCount(0);
});