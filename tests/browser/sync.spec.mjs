import { existsSync, readFileSync } from "node:fs";
import { test, expect, webkit, devices } from "@playwright/test";
import { randomUUID } from "node:crypto";

const base = process.env.BASE || "https://localhost:8787";
const ownerState = "/tmp/owner-state.json";
const ignoreHTTPSErrors = ["127.0.0.1", "localhost"].includes(new URL(base).hostname);

// The board is open to read; writes need the owner passkey session. The desktop context signs in
// with a virtual authenticator (Chromium-only); the WebKit mobile context reuses that session
// cookie through the desktop context's storage state.
async function signInWithPasskey(page, context) {
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true
    }
  });
  await page.goto(new URL("/my-ideas", base).href);
  // Model the browser reporting no existing passkey on a first visit.
  await page.evaluate(() => {
    navigator.credentials.get = async () => { throw new DOMException("No passkey", "NotAllowedError"); };
  });
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
}

async function openBoard(page) {
  await page.goto(new URL("/board", base).href);
}

test("desktop moves sync to iPhone WebKit, including reload and offline retry", async ({ browser }) => {
  test.setTimeout(90000);
  // Reuse the owner session established by the owner-flow test when available; otherwise sign in.
  // This test writes to the board, so it needs the owner session; skip if neither is available.
  const desktop = await browser.newContext({ ignoreHTTPSErrors });
  const a = await desktop.newPage();
  if (existsSync(ownerState)) {
    await desktop.addCookies(JSON.parse(readFileSync(ownerState, "utf8")).cookies);
  } else {
    await signInWithPasskey(a, desktop);
    // Persist the session when this account owns the board so later tests can reuse it.
    if (await a.locator(".banner").count() > 0) {
      writeFileSync(ownerState, JSON.stringify(await desktop.storageState()));
    }
  }
  await a.goto(new URL("/board", base).href);
  // Confirm the session can write before running the sync scenario.
  const canWrite = await a.evaluate(async () => {
    const response = await fetch("/api/tasks", {
      method: "POST", headers: { Origin: location.origin, "Content-Type": "application/json" }, body: "[]"
    });
    return response.status !== 401;
  });
  test.skip(!canWrite, "No owner session available for board writes on this Worker.");
  const storageState = await desktop.storageState();
  const mobileBrowser = await webkit.launch();
  const mobile = await mobileBrowser.newContext({ ...devices["iPhone 13"], ignoreHTTPSErrors, storageState });
  const b = await mobile.newPage();
  const title = "Sync verification " + randomUUID();
  const errors = [];
  a.on("pageerror", error => errors.push(error.message));
  b.on("pageerror", error => errors.push(error.message));
  let taskId;
  let secondTaskId;
  let goalId;
  let ideaId;
  let customItemId;
  let parentIdeaId;
  try {
    await Promise.all([openBoard(a), openBoard(b)]);
    await expect(a.locator("#sync-status")).toHaveAttribute("data-state", "saved", { timeout: 20000 });
    await expect(b.locator("#sync-status")).toHaveAttribute("data-state", "saved", { timeout: 20000 });
    for (const page of [a, b]) {
      const section = page.locator("#idea-management");
      await expect(section.getByRole("button", { name: "Idea", exact: true })).toBeVisible();
      const counters = await section.locator(".badge-row").boundingBox();
      const toolbar = await section.locator(".toolbar").boundingBox();
      expect(toolbar.y - (counters.y + counters.height)).toBeGreaterThanOrEqual(16);
    }
    const goals = a.locator("#goal-management");
    const tasks = a.locator("#task-management");
    const ideas = a.locator("#idea-management");
    for (const section of [goals, tasks, ideas]) {
      await expect(section.locator("[data-control]")).toHaveCount(14);
      await expect(section.locator('[data-status="backlog"] .column-title')).toHaveText("Initiating");
    }
    await expect(tasks.getByRole("button", { name: "New task" })).toBeHidden();
    await expect(a.locator("#board-sections > details > summary")).toHaveText(["Ideas", "Goals", "Tasks"]);
    await expect(ideas.getByRole("button", { name: "Idea", exact: true })).toBeVisible();
    await expect(goals.getByRole("button", { name: "New goal" })).toBeHidden();
    await goals.locator("summary").click();
    await b.locator("#goal-management summary").click();
    await expect(goals.getByRole("button", { name: "New goal" })).toBeVisible();
    await goals.locator("summary").click();
    await expect(goals.getByRole("button", { name: "New goal" })).toBeHidden();
    await goals.locator("summary").click();
    const goalTitle = "Goal " + randomUUID();
    await goals.getByRole("button", { name: "New goal" }).click();
    await a.locator("#task-title").fill(goalTitle);
    await a.locator('#task-form button[type="submit"]').click();
    const goal = goals.locator(".card").filter({ hasText: goalTitle });
    goalId = await goal.getAttribute("data-id");
    await expect(b.locator("#goal-management h3", { hasText: goalTitle })).toBeVisible({ timeout: 15000 });
    await goal.dragTo(goals.locator('[data-status="done"]'));
    await expect(b.locator('#goal-management [data-status="done"] .card').filter({ hasText: goalTitle }).locator(".status-select"))
      .toHaveValue("done", { timeout: 15000 });
    await expect(goals.locator('[data-control="progress-text"]')).toHaveText("100% complete");

    const ideaTitle = "Idea " + randomUUID();
    ideaId = randomUUID();
    await ideas.getByRole("button", { name: "Import" }).click();
    await a.locator("#import-text").fill(JSON.stringify([{ id: ideaId, title: ideaTitle, kind: "idea", status: "done" }]));
    await a.locator("#import-submit").click();
    const idea = ideas.locator(".card").filter({ hasText: ideaTitle });
    const mobileIdea = b.locator("#idea-management h3", { hasText: ideaTitle });
    await expect(mobileIdea).toBeVisible({ timeout: 15000 });
    await ideas.getByRole("searchbox").fill("no matches");
    await expect(idea).toBeHidden();
    await expect(goal).toBeVisible();
    await ideas.getByRole("searchbox").clear();
    await ideas.getByRole("button", { name: "Export" }).click();
    const exported = JSON.parse(await a.locator("#import-text").inputValue());
    expect(exported.find(item => item.id === ideaId)?.kind).toBe("idea");
    expect(exported.some(item => item.id === goalId)).toBe(false);
    await a.locator("#close-import").click();
    await ideas.getByRole("button", { name: "Clear done" }).click();
    await expect(mobileIdea).toBeHidden({ timeout: 15000 });
    await expect(goal).toBeVisible();

    await tasks.locator("summary").click();
    await b.locator("#task-management summary").click();
    await tasks.getByRole("button", { name: "New task" }).click();
    await a.locator("#task-title").fill(title);
    await a.locator('#task-form button[type="submit"]').click();
    const cardA = a.locator(".card").filter({ has: a.locator("h3", { hasText: title }) });
    taskId = await cardA.getAttribute("data-id");
    await expect(b.locator('#task-management [data-status="backlog"] .card h3', { hasText: title })).toBeVisible({ timeout: 15000 });
    const secondTitle = "Rank anchor " + randomUUID();
    await tasks.getByRole("button", { name: "New task" }).click();
    await a.locator("#task-title").fill(secondTitle);
    await a.locator('#task-form button[type="submit"]').click();
    const secondCard = tasks.locator(".card").filter({ hasText: secondTitle });
    secondTaskId = await secondCard.getAttribute("data-id");
    const rankedTitles = (page) => page.locator('#task-management [data-status="backlog"] .card h3')
      .filter({ hasText: /^(Sync verification|Rank anchor) / });
    await expect(rankedTitles(b)).toHaveText([secondTitle, title], { timeout: 15000 });
    await cardA.dragTo(secondCard, { targetPosition: { x: 20, y: 5 } });
    await expect(rankedTitles(a)).toHaveText([title, secondTitle]);
    await expect(rankedTitles(b)).toHaveText([title, secondTitle], { timeout: 15000 });
    await b.reload();
    await b.locator("#task-management summary").click();
    await expect(rankedTitles(b)).toHaveText([title, secondTitle]);
    await cardA.locator(".status-select").selectOption("doing");
    await expect(b.locator('#task-management [data-status="doing"] .card h3', { hasText: title })).toBeVisible({ timeout: 15000 });
    await b.reload();
    await expect(b.locator('#task-management [data-control="new-task"]')).toBeHidden();
    await b.locator("#task-management summary").click();
    await expect(b.locator('#task-management [data-status="doing"] .card h3', { hasText: title })).toBeVisible({ timeout: 15000 });
    await mobile.setOffline(true);
    await b.locator(`.card[data-id="${taskId}"] .status-select`).selectOption("done");
    await expect(b.locator("#sync-status")).toContainText("Sync unavailable", { timeout: 20000 });
    await mobile.setOffline(false);
    await b.reload();
    await expect(a.locator('#task-management [data-status="done"] .card h3', { hasText: title })).toBeVisible({ timeout: 15000 });
    await expect(b.locator("#sync-status")).toHaveAttribute("data-state", "saved", { timeout: 15000 });
    await a.getByRole("button", { name: "Edit categories" }).click();
    await a.getByRole("button", { name: "Move Goals up" }).click();
    await a.getByLabel("Goals background color").fill("#245f93");
    await a.getByRole("button", { name: "Save changes" }).click();
    await a.reload();
    await expect(a.locator("#board-sections > details > summary")).toHaveText(["Goals", "Ideas", "Tasks"]);
    await expect(a.locator("#board-sections > details[open] > summary")).toHaveText(["Goals"]);
    await expect(a.locator("#goal-management")).toHaveAttribute("style", /--category-background: #245f93/);
    await a.getByRole("button", { name: "Edit categories" }).click();
    await a.getByRole("button", { name: "Reset Goals background" }).click();
    await a.getByRole("button", { name: "Save changes" }).click();
    await expect(a.locator("#goal-management")).not.toHaveAttribute("style", /--category-background/);
    await expect(b.locator("#board-sections > details > summary")).toHaveText(["Ideas", "Goals", "Tasks"]);
    const categoryName = "Research " + randomUUID();
    const itemTitle = "Transferred " + randomUUID();
    await a.getByRole("button", { name: "Edit categories" }).click();
    await a.getByRole("textbox", { name: "Category name" }).fill(categoryName);
    await a.getByRole("button", { name: "Add category" }).click();
    await expect(a.getByRole("button", { name: `Delete ${categoryName} category` })).toBeVisible();
    await a.locator("#cancel-category-order").click();
    const desktopCategory = a.locator("#board-sections > details").filter({ has: a.locator("summary", { hasText: categoryName }) });
    const mobileCategory = b.locator("#board-sections > details").filter({ has: b.locator("summary", { hasText: categoryName }) });
    await expect(mobileCategory.locator("summary")).toBeVisible({ timeout: 15000 });
    await tasks.locator("summary").click();
    await cardA.getByRole("button", { name: title }).click();
    await expect(desktopCategory.locator(".parent-scope-title")).toHaveText("Task: " + title);
    await desktopCategory.getByRole("button", { name: "New item" }).click();
    await expect(a.getByRole("combobox", { name: "Task", exact: true })).toHaveValue(taskId);
    await a.locator("#task-title").fill(itemTitle);
    await a.locator('#task-form button[type="submit"]').click();
    customItemId = await desktopCategory.locator(".card").filter({ hasText: itemTitle }).getAttribute("data-id");
    await b.locator("#task-management summary").click();
    await b.locator("#task-management").getByRole("button", { name: title }).click();
    await expect(mobileCategory.locator("h3", { hasText: itemTitle })).toBeVisible({ timeout: 15000 });
    await expect(mobileCategory.getByRole("button", { name: itemTitle })).toHaveCount(0);
    await a.getByRole("button", { name: "Edit categories" }).click();
    await a.getByRole("button", { name: `Delete ${categoryName} category` }).click();
    await a.getByLabel("Move its items to").selectOption("task");
    await a.getByRole("button", { name: "Move items and delete" }).click();
    await expect(desktopCategory).toHaveCount(0);
    await a.locator("#cancel-category-order").click();
    await expect(mobileCategory).toHaveCount(0, { timeout: 15000 });
    await b.locator("#task-management summary").click();
    await expect(b.locator("#task-management h3", { hasText: itemTitle })).toBeVisible();
    await a.getByRole("button", { name: "Edit categories" }).click();
    await a.getByRole("button", { name: "Move Ideas up" }).click();
    await a.getByRole("button", { name: "Save changes" }).click();
    await goals.locator("summary").click();
    const parentTitle = "Parent idea " + randomUUID();
    await ideas.getByRole("button", { name: "Idea", exact: true }).click();
    await a.locator("#task-title").fill(parentTitle);
    await a.locator('#task-form button[type="submit"]').click();
    const parentCard = ideas.locator(".card").filter({ hasText: parentTitle });
    parentIdeaId = await parentCard.getAttribute("data-id");
    await goal.getByRole("button", { name: "Edit" }).click();
    await a.getByRole("combobox", { name: "Idea", exact: true }).selectOption(parentIdeaId);
    await a.locator('#task-form button[type="submit"]').click();
    await tasks.locator("summary").click();
    await cardA.getByRole("button", { name: "Edit" }).click();
    await a.getByRole("combobox", { name: "Goal", exact: true }).selectOption(goalId);
    await a.locator('#task-form button[type="submit"]').click();

    await parentCard.getByRole("button", { name: parentTitle }).click();
    await expect(goals.locator(".parent-scope-title")).toHaveText("Idea: " + parentTitle);
    await expect(goal).toBeVisible();
    await goal.getByRole("button", { name: goalTitle }).click();
    await expect(tasks.locator(".parent-scope-title")).toHaveText("Goal: " + goalTitle);
    await expect(cardA).toBeVisible();
    await expect(secondCard).toHaveCount(0);
    await tasks.getByRole("button", { name: "New task" }).click();
    await expect(a.getByRole("combobox", { name: "Goal", exact: true })).toHaveValue(goalId);
    await a.locator("#cancel-task").click();
    await tasks.getByRole("button", { name: "Show all tasks" }).click();
    await expect(secondCard).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    const ids = [taskId, secondTaskId, goalId, ideaId, customItemId, parentIdeaId].filter(Boolean);
    if (ids.length) {
      // Cleanup deletes through the authenticated board page (the API needs the owner session).
      await a.goto(new URL("/board", base).href);
      const response = await a.evaluate(async (ids) => {
        const result = await fetch("/api/tasks", {
          method: "POST",
          headers: { Origin: location.origin, "Content-Type": "application/json" },
          body: JSON.stringify(ids.map(taskId => ({ id: crypto.randomUUID(), type: "delete", taskId })))
        });
        return result.status;
      }, ids);
      expect(response).toBe(200);
    }
    await desktop.close();
    await mobileBrowser.close();
  }
});
