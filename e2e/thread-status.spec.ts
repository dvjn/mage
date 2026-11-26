import { type Browser, expect, type Page, test } from "@playwright/test";

import { joinSpaceOf } from "./seed.ts";

// Sign-ups are rate limited per client address; each person counts as their own client, in every
// worker running this file.
let client = 120;
function nextClient(index: number) {
  client += 1;
  return { "X-Forwarded-For": `192.0.${index + 20}.${client}` };
}
test.beforeEach(async ({ context }, testInfo) => {
  await context.setExtraHTTPHeaders(nextClient(testInfo.parallelIndex));
});

async function signUp(page: Page, name: string) {
  const email = `${crypto.randomUUID()}@example.com`;
  await page.goto("/signup");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
  await page.getByLabel("Confirm password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/s\/[^/]+$/);
  return email;
}

async function someoneElse(
  browser: Browser,
  index: number,
  viewport?: { width: number; height: number },
) {
  const context = await browser.newContext({
    extraHTTPHeaders: nextClient(index),
    ...(viewport && { viewport }),
  });
  return context.newPage();
}

function spaceIdOf(page: Page) {
  return new URL(page.url()).pathname.split("/")[2]!;
}

async function write(page: Page, text: string) {
  const box = page.getByLabel("Message", { exact: true });
  await box.fill(text);
  await expect(box).toHaveValue(text);
  await box.press("Enter");
  await expect(box).toHaveValue("");
}

// Starts a thread from the space's page and goes back to that page.
async function startThread(page: Page, text: string) {
  const space = page.url();
  await write(page, text);
  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  const thread = page.url();
  await page.goto(space);
  return thread;
}

// Opens the thread, once the tab has moved to its org.
async function openThread(page: Page, url: string, title: string) {
  await page.goto(url);
  await expect(page.locator("[data-slot=breadcrumb-page]")).toContainText(title);
}

// The thread's row in the sidebar's threads list, in whichever group its status puts it.
function sidebarRow(page: Page, title: string) {
  return page
    .locator("[data-sidebar=sidebar] [data-sidebar=menu-item][data-status]")
    .filter({ hasText: title });
}

// Picks the item in the thread's row's More menu in the sidebar.
async function fromRow(page: Page, title: string, item: string) {
  await page.getByRole("button", { name: `More for ${title}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

// Picks the item in the open thread's More menu in its header.
async function fromHeader(page: Page, item: string) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

function needsYou(page: Page) {
  return page.getByRole("list", { name: "Needs you" });
}

test("opening a thread clears what is new for that person only", async ({
  page,
  browser,
}, testInfo) => {
  const adaEmail = await signUp(page, "Ada Lovelace");
  const spaceId = spaceIdOf(page);
  const threadUrl = await startThread(page, "// Engines");
  const grace = await someoneElse(browser, testInfo.parallelIndex);
  const graceEmail = await signUp(grace, "Grace Hopper");
  await joinSpaceOf(adaEmail, graceEmail, "messager");

  await grace.goto(page.url());
  await fromRow(grace, "// Engines", "Follow");
  await expect(sidebarRow(grace, "Engines")).toHaveAttribute("data-status", "unread");
  await expect(sidebarRow(page, "Engines")).toHaveAttribute("data-status", "read");

  await openThread(grace, threadUrl, "Engines");
  await write(grace, "// Looks good");
  await expect(sidebarRow(grace, "Engines")).toHaveAttribute("data-status", "read");
  // Ada hears of it while she is elsewhere.
  await expect(sidebarRow(page, "Engines")).toHaveAttribute("data-status", "unread");
  await expect(page.getByRole("img", { name: "New messages" }).first()).toBeVisible();
  // The row moves to the unread threads, and does not show what they said.
  await expect(page.getByRole("list", { name: "Unread" })).toContainText("Engines");
  await expect(sidebarRow(page, "Engines")).not.toContainText("Looks good");

  await sidebarRow(page, "Engines").getByRole("link").click();
  await expect(sidebarRow(page, "Engines")).toHaveAttribute("data-status", "read");
  await grace.goto(`/s/${spaceId}`);
  await expect(sidebarRow(grace, "Engines")).toHaveAttribute("data-status", "read");
});

test("a failed run needs the person until they open it, and a run elsewhere spins", async ({
  page,
  browser,
}, testInfo) => {
  const adaEmail = await signUp(page, "Ada Lovelace");
  const threadUrl = await startThread(page, "// Card reader");
  const grace = await someoneElse(browser, testInfo.parallelIndex);
  const graceEmail = await signUp(grace, "Grace Hopper");
  await joinSpaceOf(adaEmail, graceEmail, "messager");
  await openThread(grace, threadUrl, "Card reader");

  await write(grace, "Count the cards very slowly");
  await expect(sidebarRow(page, "Card reader")).toHaveAttribute("data-status", "working");
  await expect(
    sidebarRow(page, "Card reader").getByRole("img", { name: /^Working/ }),
  ).toBeVisible();
  await grace.getByRole("button", { name: "Stop" }).click();
  await expect(sidebarRow(page, "Card reader")).not.toHaveAttribute("data-status", "working");

  await write(grace, "^fail The provider is over its limit.");
  await expect(sidebarRow(page, "Card reader")).toHaveAttribute("data-status", "failed");
  await expect(needsYou(page)).toContainText("Card reader");
  await expect(
    needsYou(page).getByRole("img", { name: /^Failed · .*over its limit/ }),
  ).toBeVisible();
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon-attention.svg");
  await expect(page).toHaveTitle("Mage");

  await needsYou(page)
    .getByRole("link", { name: /Card reader/ })
    .click();
  await expect(page).toHaveURL(threadUrl);
  // Rows hold still while the pointer is over the list.
  await page.mouse.move(800, 400);
  await expect(needsYou(page)).toHaveCount(0);
  await expect(sidebarRow(page, "Card reader")).toHaveAttribute("data-status", "read");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.svg");
  await expect(page).toHaveTitle("Mage");
});

test("a viewer sees the agent paused while a messager's call waits for approval", async ({
  page,
  browser,
}, testInfo) => {
  const adaEmail = await signUp(page, "Ada Lovelace");
  const spaceId = spaceIdOf(page);
  const made = await page.request.post("/api/v1/org/tool-policies", {
    data: {
      name: "Sign-off",
      color: "orange",
      use: "none",
      users: [],
      approvers: ["editors"],
      independent: false,
    },
  });
  const policy = ((await made.json()) as { id: string }).id;
  const res = await page.request.patch(`/api/v1/spaces/${spaceId}/tools`, {
    data: { toolIds: ["thread.rename"], policy },
  });
  expect(res.ok()).toBe(true);
  const threadUrl = await startThread(page, "// Looms");
  const grace = await someoneElse(browser, testInfo.parallelIndex);
  const graceEmail = await signUp(grace, "Grace Hopper");
  await joinSpaceOf(adaEmail, graceEmail, "messager");
  const alan = await someoneElse(browser, testInfo.parallelIndex);
  const alanEmail = await signUp(alan, "Alan Turing");
  await joinSpaceOf(adaEmail, alanEmail, "viewer");
  await alan.goto(page.url());

  await openThread(grace, threadUrl, "Looms");
  await write(grace, '^tool thread.rename {"title":"Weaving"}');

  await expect(sidebarRow(page, "Looms")).toHaveAttribute("data-status", "waiting");
  await expect(needsYou(page).getByRole("img", { name: /^Waiting for you/ })).toBeVisible();
  await expect(sidebarRow(alan, "Looms")).toHaveAttribute("data-status", "paused");
  await expect(
    sidebarRow(alan, "Looms").getByRole("img", { name: "Paused · waiting for someone to approve" }),
  ).toBeVisible();
  await expect(needsYou(alan)).toHaveCount(0);
});

test("a shared thread shows its status in the same row, also on a phone", async ({
  page,
  browser,
}, testInfo) => {
  await signUp(page, "Ada Lovelace");
  const threadUrl = await startThread(page, "// Gears");
  await page.goto(threadUrl);
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByRole("button", { name: "Create link" }).click();
  const link = page.getByLabel("Invite link");
  await expect(link).toHaveValue(/\/invite\//);
  const url = await link.inputValue();
  await page.keyboard.press("Escape");

  const hedy = await someoneElse(browser, testInfo.parallelIndex, { width: 390, height: 844 });
  await signUp(hedy, "Hedy Lamarr");
  await hedy.goto(url);
  await expect(hedy.locator("[data-slot=breadcrumb-page]")).toContainText("Gears");
  await fromHeader(hedy, "Follow");
  await hedy.getByRole("button", { name: "More", exact: true }).click();
  await expect(hedy.getByRole("menuitem", { name: "Unfollow" })).toBeVisible();
  await hedy.keyboard.press("Escape");
  await hedy.goto("/shared");
  const row = hedy
    .getByRole("table", { name: "Shared threads" })
    .getByRole("link", { name: /Gears/ });
  await expect(row).toHaveAttribute("data-status", "read");

  await write(page, "// Another note");
  await expect(row).toHaveAttribute("data-status", "unread");
  // The status's glyph sits at the end of the title's line, named for those who cannot see it.
  await expect(row.getByRole("img", { name: "New messages" })).toBeVisible();
  await expect(row).toContainText("Ada Lovelace's Space");
  await expect(row).not.toContainText("Another note");
});

test("only a thread the person follows comes to their unread threads", async ({
  page,
  browser,
}, testInfo) => {
  const adaEmail = await signUp(page, "Ada Lovelace");
  const spaceId = spaceIdOf(page);
  const threadUrl = await startThread(page, "// Pistons");
  const grace = await someoneElse(browser, testInfo.parallelIndex);
  const graceEmail = await signUp(grace, "Grace Hopper");
  await joinSpaceOf(adaEmail, graceEmail, "messager");
  await grace.goto(page.url());
  const unread = grace.getByRole("list", { name: "Unread" });

  await openThread(page, threadUrl, "Pistons");
  await write(page, "// One");
  await expect(sidebarRow(grace, "Pistons")).toHaveAttribute("data-status", "read");

  await fromRow(grace, "// Pistons", "Follow");
  await write(page, "// Two");
  await expect(unread).toContainText("Pistons");

  await openThread(grace, threadUrl, "Pistons");
  await fromHeader(grace, "Unfollow");
  await grace.getByRole("button", { name: "More", exact: true }).click();
  await expect(grace.getByRole("menuitem", { name: "Follow" })).toBeVisible();
  await grace.keyboard.press("Escape");
  await grace.goto(`/s/${spaceId}`);
  await write(page, "// Three");
  await expect(sidebarRow(grace, "Pistons")).toHaveAttribute("data-status", "read");
  await expect(unread).toHaveCount(0);
});

test("the space's level brings new threads to unread, and mute takes them away", async ({
  page,
  browser,
}, testInfo) => {
  const adaEmail = await signUp(page, "Ada Lovelace");
  await startThread(page, "// Levers");
  const grace = await someoneElse(browser, testInfo.parallelIndex);
  const graceEmail = await signUp(grace, "Grace Hopper");
  await joinSpaceOf(adaEmail, graceEmail, "messager");
  await grace.goto(page.url());
  // Grace's tab is in Ada's space once its threads show.
  await expect(sidebarRow(grace, "Levers")).toHaveAttribute("data-status", "read");
  const unread = grace.getByRole("list", { name: "Unread" });
  const dialog = grace.getByRole("dialog", { name: "Notifications" });

  await grace.getByRole("button", { name: "Notifications", exact: true }).click();
  await dialog.getByRole("radio", { name: "All" }).click();
  await expect(dialog.getByRole("radio", { name: "All" })).toBeChecked();
  await grace.keyboard.press("Escape");

  await startThread(page, "// Gears");
  await expect(unread).toContainText("Gears");
  // A thread from before stays as it was.
  await expect(sidebarRow(grace, "Levers")).toHaveAttribute("data-status", "read");

  await grace.getByRole("button", { name: "Notifications", exact: true }).click();
  await dialog.getByRole("radio", { name: "Mute" }).click();
  await expect(dialog.getByRole("radio", { name: "Mute" })).toBeChecked();
  await grace.keyboard.press("Escape");
  await expect(sidebarRow(grace, "Gears")).toHaveAttribute("data-status", "read");
  await expect(unread).toHaveCount(0);
});
