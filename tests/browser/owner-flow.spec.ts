import { test, expect } from "@playwright/test";

const base = process.env.BASE || "https://localhost:8787";

test.use({ ignoreHTTPSErrors: ["127.0.0.1", "localhost"].includes(new URL(base).hostname) });

async function createIdea(page: import("@playwright/test").Page, title: string) {
  await page.locator("#add").getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Save new idea" }).click();
  await expect(page.locator(".cards").getByText(title, { exact: true })).toBeVisible();
}

// The page reloads itself after passkey verification; settle the navigation before asserting.
async function afterSignIn(page: import("@playwright/test").Page) {
  // Wait for the self-reload to finish: the sign-in button disappears once a session exists.
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("the first passkey account owns the open board and can move ideas without a donation", async ({ page, context }) => {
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
  await expect(page.locator(".banner")).toContainText("You manage this board");

  // New ideas land at the bottom; the owner sees edit controls.
  await createIdea(page, "Owner first idea");
  await createIdea(page, "Owner second idea");
  const titles = await page.locator(".cards h2").allTextContents();
  expect(titles.slice(-2)).toEqual(["Owner first idea", "Owner second idea"]);

  // The owner moves the second idea up without a donation.
  await page.locator(".cards", { has: page.getByText("Owner second idea", { exact: true }) }).getByRole("button", { name: "Move up" }).click();
  await expect(page.locator(".cards h2")).toHaveText(["Owner second idea", "Owner first idea"]);
});

test("a signed-in non-owner reads the board and asks for a donation-based move", async ({ page, context }) => {
  // The owner session from the previous test persists in this origin's storage; clear it and create a second passkey.
  await context.clearCookies();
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
  await afterSignIn(page);
  await expect(page.locator(".banner")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Move up" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Donate to move up" }).first()).toBeVisible();

  // Ask for a donation-based move; the owner confirms it.
  await page.locator(".cards", { has: page.getByText("Owner second idea", { exact: true }) }).getByRole("button", { name: /I donated/ }).click();
  await expect(page).toHaveURL(/#pending/);

  const owner = await context.newPage();
  await owner.goto(base + "/my-ideas");
  await expect(owner.locator("#pending")).toContainText("Owner second idea");
  await owner.getByRole("button", { name: "Confirm donation" }).click();
  await expect(owner.locator(".cards h2")).toHaveText(["Owner second idea", "Owner first idea"]);
  await expect(owner.locator("#pending")).toHaveCount(0);
});