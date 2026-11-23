import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";

import { joinSpaceOf } from "./seed.ts";

// Sign-ups are rate limited per client address; each person counts as their own client, in every
// worker running this file.
let client = 160;
function nextClient(index: number) {
  client += 1;
  return { "X-Forwarded-For": `192.0.${index + 40}.${client}` };
}

// Stands in for the browser's pop-ups: allowed or not yet asked, recording each one shown.
async function stubPopups(context: BrowserContext, permission: "granted" | "default") {
  await context.addInitScript((given) => {
    const shown: { title: string; body?: string; tag?: string }[] = [];
    (window as unknown as { shownPopups: typeof shown }).shownPopups = shown;
    class Stub extends EventTarget {
      static permission = given;
      static requestPermission = () => Promise.resolve(given);
      constructor(title: string, options: { body?: string; tag?: string } = {}) {
        super();
        shown.push({ title, ...options });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", { value: Stub, configurable: true });
  }, permission);
}

async function shownPopups(page: Page) {
  return page.evaluate(
    () => (window as unknown as { shownPopups: { title: string; tag?: string }[] }).shownPopups,
  );
}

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

async function someoneElse(browser: Browser, index: number) {
  const context = await browser.newContext({ extraHTTPHeaders: nextClient(index) });
  await stubPopups(context, "granted");
  return context.newPage();
}

async function write(page: Page, text: string) {
  const box = page.getByLabel("Message", { exact: true });
  await box.fill(text);
  await expect(box).toHaveValue(text);
  await box.press("Enter");
  await expect(box).toHaveValue("");
}

function sidebarRow(page: Page, title: string) {
  return page
    .locator("[data-sidebar=sidebar] [data-sidebar=menu-item][data-status]")
    .filter({ hasText: title });
}

test("a reply in a followed thread pops up once, unless the thread is open", async ({
  page,
  browser,
}, testInfo) => {
  await page.context().setExtraHTTPHeaders(nextClient(testInfo.parallelIndex));
  const adaEmail = await signUp(page, "Ada Lovelace");
  await write(page, "// Gears");
  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  const threadUrl = page.url();
  const grace = await someoneElse(browser, testInfo.parallelIndex);
  const graceEmail = await signUp(grace, "Grace Hopper");
  await joinSpaceOf(adaEmail, graceEmail, "messager");
  await grace.goto(threadUrl);
  await expect(grace.locator("[data-slot=breadcrumb-page]")).toContainText("Gears");
  await grace.getByRole("button", { name: "More", exact: true }).click();
  await grace.getByRole("menuitem", { name: "Follow" }).click();
  await grace.getByRole("link", { name: "Artifacts" }).click();
  await expect(sidebarRow(grace, "Gears")).toHaveAttribute("data-status", "read");

  await write(page, "// Teeth");
  await expect(sidebarRow(grace, "Gears")).toHaveAttribute("data-status", "unread");
  await expect.poll(async () => shownPopups(grace)).toHaveLength(1);
  const [popup] = await shownPopups(grace);
  expect(popup!.title).toContain("Gears");
  expect(popup!.tag).toContain(new URL(threadUrl).pathname.split("/")[2]);

  // With the thread open in front, nothing pops up.
  await sidebarRow(grace, "Gears").getByRole("link").click();
  await expect(sidebarRow(grace, "Gears")).toHaveAttribute("data-status", "read");
  await write(page, "// Cogs");
  await expect(grace.getByText("Cogs")).toBeVisible();
  expect(await shownPopups(grace)).toHaveLength(1);
});

test("the banner offers pop-ups until closed, and stays closed", async ({ page }, testInfo) => {
  await page.context().setExtraHTTPHeaders(nextClient(testInfo.parallelIndex));
  await stubPopups(page.context(), "default");
  await signUp(page, "Ada Lovelace");
  const banner = page.getByRole("region", { name: "Notifications" });
  await expect(banner).toContainText("Get notified when a thread needs you");
  await expect(banner.getByRole("button", { name: "Enable notifications" })).toBeVisible();
  await banner.getByRole("button", { name: "Close" }).click();
  await expect(banner).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Notifications" })).toBeVisible();
  await expect(banner).toHaveCount(0);
});
