import { test, expect } from "@playwright/test";
const base = "https://localhost:8787";
test.use({ ignoreHTTPSErrors: true });
test("demo: open board with donation promotion", async ({ page, context }) => {
  // Anonymous visitor sees the open list and adds an idea.
  await page.goto(base + "/my-ideas");
  const title = "Community idea " + Date.now();
  await page.locator("#add").getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Save new idea" }).click();
  await expect(page.locator(".cards").getByText(title, { exact: true })).toBeVisible();
  await page.screenshot({ path: "/tmp/demo-anon.png", fullPage: true });

  // First passkey account becomes the owner.
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
  });
  await page.evaluate(() => { navigator.credentials.get = async () => { throw new DOMException("No passkey", "NotAllowedError"); }; });
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
  await expect(page.locator(".banner")).toContainText("You manage this board");
  await page.screenshot({ path: "/tmp/demo-owner.png", fullPage: true });
});
