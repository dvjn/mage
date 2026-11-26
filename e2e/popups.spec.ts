import {
  type Browser,
  type BrowserContext,
  devices,
  expect,
  type Page,
  test,
} from "@playwright/test";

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
    () =>
      (window as unknown as { shownPopups: { title: string; body?: string; tag?: string }[] })
        .shownPopups,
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
  expect(popup!.title).toBe("Mage · // Gears");
  expect(popup!.tag).toContain(new URL(threadUrl).pathname.split("/")[2]);

  // With the thread open in front, nothing pops up.
  await sidebarRow(grace, "Gears").getByRole("link").click();
  await expect(sidebarRow(grace, "Gears")).toHaveAttribute("data-status", "read");
  await write(page, "// Cogs");
  await expect(grace.getByText("Cogs")).toBeVisible();
  expect(await shownPopups(grace)).toHaveLength(1);
});

test("the shell offers pop-ups until closed, and stays closed", async ({ page }, testInfo) => {
  await page.context().setExtraHTTPHeaders(nextClient(testInfo.parallelIndex));
  await stubPopups(page.context(), "default");
  await signUp(page, "Ada Lovelace");
  const offer = page.getByRole("region", { name: "Notifications" });
  await expect(offer.getByRole("button", { name: "Enable notifications" })).toBeVisible();
  await offer.getByRole("button", { name: "Close" }).click();
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
  await expect(offer).toHaveCount(0);
});

test("in a narrow window the offer wraps rather than being cut off", async ({ page }, testInfo) => {
  await page.context().setExtraHTTPHeaders(nextClient(testInfo.parallelIndex));
  await page.setViewportSize({ width: 390, height: 800 });
  await stubPopups(page.context(), "default");
  await signUp(page, "Ada Lovelace");
  const offer = page
    .getByRole("region", { name: "Notifications" })
    .getByText("Get notified when a thread needs you");
  await expect(offer).toBeVisible();
  const cut = await offer.evaluate((text) => text.scrollWidth > text.clientWidth);
  expect(cut).toBe(false);
  expect((await offer.boundingBox())!.height).toBeGreaterThan(24);
});

test("a phone is never offered pop-ups", async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    ...devices["Pixel 7"],
    extraHTTPHeaders: nextClient(testInfo.parallelIndex),
  });
  await stubPopups(context, "default");
  const page = await context.newPage();
  await signUp(page, "Ada Lovelace");
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Notifications" })).toHaveCount(0);
  await context.close();
});

test("the reply to a thread its starter left pops up for them once", async ({
  browser,
}, testInfo) => {
  const ada = await someoneElse(browser, testInfo.parallelIndex);
  await signUp(ada, "Ada Lovelace");
  await write(ada, "Tell me slowly");
  await expect(ada).toHaveURL(/\/t\/[^/]+$/);
  const threadId = new URL(ada.url()).pathname.split("/")[2]!;
  await ada.getByRole("link", { name: "Artifacts" }).click();
  await expect(ada).not.toHaveURL(/\/t\//);

  await expect.poll(async () => shownPopups(ada), { timeout: 15_000 }).toHaveLength(1);
  const [popup] = await shownPopups(ada);
  expect(popup!.tag).toContain(threadId);
  expect(popup!.body).toContain("I have read 1 message");
  await expect(sidebarRow(ada, "Tell me slowly")).toHaveAttribute("data-status", "unread");
  expect(await shownPopups(ada)).toHaveLength(1);
});
