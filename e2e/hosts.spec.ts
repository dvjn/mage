import { expect, type Page, test } from "@playwright/test";

import { addUncheckedHost } from "./seed.ts";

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

test("an owner starts adding a host, and installs a saved host's key from its row", async ({
  page,
}) => {
  const email = await signUp(page);
  await page.goto("/org/general");
  await page.getByRole("link", { name: "Hosts" }).click();
  await expect(page).toHaveURL(/\/org\/hosts$/);
  await expect(page.getByText("No hosts")).toBeVisible();

  await page.getByRole("button", { name: "Add host" }).click();
  const dialog = page.getByRole("dialog", { name: "Add host" });
  await expect(dialog).toHaveAccessibleDescription(/^Step 1 of 3\./);
  await dialog.getByLabel("Name").fill("build box");
  await expect(dialog.getByLabel("Description")).toHaveAccessibleDescription(
    "The agent reads this to decide when to use the host.",
  );
  await dialog.getByRole("button", { name: "Next" }).click();
  // A problem shows at its field.
  await expect(dialog.getByLabel("Name")).toHaveAccessibleDescription(/^Use letters/);
  await expect(dialog.getByLabel("Name")).toBeFocused();
  await dialog.getByLabel("Name").fill("build");
  await dialog.getByRole("button", { name: "Next" }).click();

  await expect(dialog).toHaveAccessibleDescription(/^Step 2 of 3\./);
  await dialog.getByLabel("Address").fill("127.0.0.1");
  // Nothing listens there.
  await dialog.getByLabel("Port").fill("1");
  await dialog.getByLabel("User").fill("admin");
  // Next waits for the host to be reached.
  await expect(dialog.getByRole("button", { name: "Next" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(dialog.getByLabel("Address")).toHaveAccessibleDescription(/unreachable/);
  await expect(dialog.getByLabel("Address")).toBeFocused();
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByLabel("Name")).toHaveValue("build");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // Nothing is saved before access works.
  await expect(page.getByText("No hosts")).toBeVisible();

  await addUncheckedHost(email, { name: "build", address: "127.0.0.1", port: 1, login: "admin" });
  await page.reload();
  const row = page.getByRole("listitem", { name: "build" });
  await row.getByRole("button", { name: "More for build" }).click();
  await page.getByRole("menuitem", { name: "Check connection" }).click();
  await expect(row.getByText("Failed")).toBeVisible();
  await expect(row.getByRole("alert")).toContainText("unreachable");

  await row.getByRole("button", { name: "More for build" }).click();
  await page.getByRole("menuitem", { name: "Enter password" }).click();
  const opened = page.getByRole("dialog", { name: "build" });
  await expect(opened).toHaveAccessibleDescription(/^Step 3 of 3\. Let Mage sign in as admin\./);
  await expect(opened.getByLabel("Password for admin")).toBeFocused();
  await opened.getByLabel("Password for admin").fill("secret");
  await opened.getByRole("button", { name: "Install key" }).click();
  await expect(opened.getByLabel("Password for admin")).toHaveAccessibleDescription(/unreachable/);
  await opened.getByRole("button", { name: "Use the key" }).click();
  await expect(opened.getByRole("textbox", { name: "Command" })).toHaveValue(
    /authorized_keys.*'ssh-ed25519 /,
  );
  await opened.getByRole("button", { name: "Check access" }).click();
  await expect(opened.getByRole("status")).toContainText("Failed · The host is unreachable");
  await expect(opened.getByRole("button", { name: "Done" })).toBeDisabled();
  await opened.getByRole("button", { name: "Close" }).click();

  await row.getByRole("button", { name: "More for build" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("No hosts")).toBeVisible();
});
