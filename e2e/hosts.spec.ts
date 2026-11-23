import { expect, type Page, test } from "@playwright/test";

// Sign-ups are rate limited per client address; each person counts as their own client, in every
// worker running this file.
let client = 900;
test.beforeEach(async ({ context }, testInfo) => {
  client += 1;
  await context.setExtraHTTPHeaders({
    "X-Forwarded-For": `192.0.${testInfo.parallelIndex}.${client}`,
  });
});

async function signUp(page: Page) {
  await page.goto("/signup");
  await page.getByLabel("Name", { exact: true }).fill("Ada Lovelace");
  await page.getByLabel("Email").fill(`${crypto.randomUUID()}@example.com`);
  await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
  await page.getByLabel("Confirm password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/s\/[^/]+$/);
}

test("an owner adds a host, sees its key, a failed check and install, and removes it", async ({
  page,
}) => {
  await signUp(page);
  await page.goto("/org/general");
  await page.getByRole("link", { name: "Hosts" }).click();
  await expect(page).toHaveURL(/\/org\/hosts$/);
  await expect(page.getByText("No hosts")).toBeVisible();

  await page.getByRole("button", { name: "Add host" }).click();
  const dialog = page.getByRole("dialog", { name: "Add host" });
  await dialog.getByLabel("Name").fill("build");
  await dialog.getByLabel("Address").fill("127.0.0.1");
  // Nothing listens there.
  await dialog.getByLabel("Port").fill("1");
  await dialog.getByLabel("User").fill("admin");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  await expect(dialog.getByRole("textbox", { name: "Public key" })).toHaveValue(/^ssh-ed25519 /);
  await expect(dialog.getByText("Not checked")).toBeVisible();
  await dialog.getByRole("button", { name: "Check connection" }).click();
  await expect(dialog.getByText("Failed")).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("unreachable");

  await dialog.getByRole("button", { name: "Enter password" }).click();
  await expect(dialog.getByText("Mage logs in as admin once to add the key.")).toBeVisible();
  await dialog.getByLabel("Password").fill("secret");
  await dialog.getByRole("button", { name: "Install key" }).click();
  await expect(dialog.getByText(/unreachable/)).toBeVisible();
  await dialog.getByRole("button", { name: "Back" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();

  const row = page.getByRole("listitem", { name: "build" });
  await expect(row.getByText("Failed")).toBeVisible();
  await expect(row.getByRole("alert")).toContainText("unreachable");

  await row.getByRole("button", { name: "More for build" }).click();
  await page.getByRole("menuitem", { name: "Enter password" }).click();
  const opened = page.getByRole("dialog", { name: "build" });
  await expect(opened.getByLabel("Password")).toBeFocused();
  await opened.getByRole("button", { name: "Back" }).click();
  await expect(opened.getByRole("textbox", { name: "Public key" })).toHaveValue(/^ssh-ed25519 /);
  await opened.getByRole("button", { name: "Done" }).click();

  await row.getByRole("button", { name: "More for build" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("No hosts")).toBeVisible();
});
