import { expect, type Page, test } from "@playwright/test";

import { addUncheckedHost, addWorkspace } from "./seed.ts";

// Sign-ups are rate limited per client address; each person counts as their own client, in every
// worker running this file.
let client = 950;
test.beforeEach(async ({ context }, testInfo) => {
  client += 1;
  await context.setExtraHTTPHeaders({
    "X-Forwarded-For": `192.0.${testInfo.parallelIndex}.${client}`,
  });
});

async function signUp(page: Page) {
  const email = `${crypto.randomUUID()}@example.com`;
  await page.goto("/signup");
  await page.getByLabel("Name", { exact: true }).fill("Ada Lovelace");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
  await page.getByLabel("Confirm password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/s\/[^/]+$/);
  return email;
}

test("an owner closes a thread's workspace from the Workspaces settings", async ({ page }) => {
  const email = await signUp(page);
  // Nothing listens there, so the folder waits to be deleted.
  const host = await addUncheckedHost(email, {
    name: "build",
    address: "127.0.0.1",
    port: 1,
    login: "admin",
  });
  await addWorkspace(email, host.id, "Deploy notes");
  await page.goto("/org/general");
  await page.getByRole("link", { name: "Workspaces" }).click();
  await expect(page).toHaveURL(/\/org\/workspaces$/);
  const row = page.getByRole("listitem", { name: "Deploy notes" });
  await expect(row).toContainText("build");

  await row.getByRole("button", { name: "More for Deploy notes" }).click();
  await page.getByRole("menuitem", { name: "Close" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Its folder and files on build are deleted.");
  await confirm.getByRole("button", { name: "Close" }).click();
  await expect(confirm).toBeHidden();
  await expect(row.getByText("Closing")).toBeVisible();
  await expect(row.getByRole("button", { name: "More for Deploy notes" })).toHaveCount(0);

  await row.getByRole("link", { name: "Deploy notes" }).click();
  await expect(
    page.getByText("Closing this workspace. Its files are being deleted.").first(),
  ).toBeVisible();
});
