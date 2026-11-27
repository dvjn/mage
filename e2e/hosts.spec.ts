import { expect, type Page, test } from "@playwright/test";

import { addRekeyedHost, addUncheckedHost } from "./seed.ts";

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

test("an owner tries adding a host, and checks, installs and removes a saved one from its row", async ({
  page,
}) => {
  const email = await signUp(page);
  await page.goto("/org/general");
  await page.getByRole("link", { name: "Environments" }).click();
  await expect(page).toHaveURL(/\/org\/environments$/);
  await expect(page.getByText("No environments")).toBeVisible();

  await page.getByRole("button", { name: "Add environment" }).click();
  const dialog = page.getByRole("dialog", { name: "Add environment" });
  const add = dialog.getByRole("button", { name: "Add environment" });
  await expect(dialog.getByRole("textbox", { name: "Public key" })).toHaveValue(
    /^ssh-ed25519 \S+ mage$/,
  );
  await expect(dialog.getByRole("textbox", { name: "Public key" })).toHaveAccessibleDescription(
    "Add to ~/.ssh/authorized_keys on the machine",
  );
  await expect(dialog.getByRole("button", { name: "Copy public key" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Copy command" })).toBeVisible();
  // Adding waits for the user, host and name; installing the key, for the user and host.
  await expect(add).toBeDisabled();
  const withPassword = dialog.getByRole("button", { name: "Add using password" });
  await expect(withPassword).toBeDisabled();
  await dialog.getByLabel("User").fill("admin");
  await dialog.getByLabel("Host", { exact: true }).fill("127.0.0.1");
  await expect(add).toBeDisabled();
  await expect(withPassword).toBeEnabled();
  await dialog.getByLabel("Name").fill("build");
  // Nothing listens there: the error stands under the row, at the host and port.
  await dialog.getByLabel("Port").fill("1");
  await add.click();
  await expect(dialog.getByLabel("Host", { exact: true })).toHaveAccessibleDescription(
    "No answer from 127.0.0.1 on port 1",
  );
  await expect(dialog.getByLabel("Port")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByLabel("Host", { exact: true })).toBeFocused();
  // The key may be installed with the password instead, in the same dialog, which goes to the
  // same machine; a refused password is cleared.
  await withPassword.click();
  const password = page.getByRole("dialog", { name: "Add using password" });
  const field = password.getByLabel("Password for admin on 127.0.0.1");
  await expect(field).toBeFocused();
  await field.fill("secret");
  await password.getByRole("button", { name: "Install key" }).click();
  await expect(field).toHaveAccessibleDescription(/unreachable/);
  await expect(field).toHaveValue("");
  await password.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByLabel("Name")).toHaveValue("build");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // Nothing is saved before the check passes.
  await expect(page.getByText("No environments")).toBeVisible();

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
  await expect(opened.getByLabel("Password for admin")).toBeFocused();
  await opened.getByLabel("Password for admin").fill("secret");
  await opened.getByRole("button", { name: "Install key" }).click();
  await expect(opened.getByLabel("Password for admin")).toHaveAccessibleDescription(/unreachable/);
  await opened.getByRole("button", { name: "Cancel" }).click();

  await row.getByRole("button", { name: "More for build" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("No environments")).toBeVisible();
});

test("an owner accepts a host's new host key after comparing it", async ({ page }) => {
  const email = await signUp(page);
  await addRekeyedHost(email, { name: "build", address: "127.0.0.1", port: 1, login: "admin" }, [
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOldOldOldOldOldOldOldOldOldOldOldOldOldOld",
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINewNewNewNewNewNewNewNewNewNewNewNewNewNew",
  ]);
  await page.goto("/org/environments");
  const row = page.getByRole("listitem", { name: "build" });
  await expect(row.getByRole("alert")).toHaveText("The host key changed");

  await row.getByRole("button", { name: "More for build" }).click();
  await expect(page.getByRole("menuitem", { name: "Enter password" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Accept new host key" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Accept new host key?" });
  await expect(dialog.getByText("Old key · ED25519")).toBeVisible();
  await expect(dialog.getByText("New key · ED25519")).toBeVisible();
  await expect(dialog.getByText(/^SHA256:/)).toHaveCount(2);

  // The new key is pinned, and the check after it finds nothing listening.
  await dialog.getByRole("button", { name: "Accept" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("alert").filter({ hasText: "Host key accepted, access failed" }),
  ).toBeVisible();
  await expect(row.getByRole("alert")).toContainText("unreachable");
  await row.getByRole("button", { name: "More for build" }).click();
  await expect(page.getByRole("menuitem", { name: "Check connection" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Accept new host key" })).toHaveCount(0);
});

test("an owner renames and describes an environment from its row", async ({ page }) => {
  const email = await signUp(page);
  await addUncheckedHost(email, {
    name: "build",
    address: "127.0.0.1",
    port: 2222,
    login: "admin",
  });
  await addUncheckedHost(email, { name: "lab", address: "127.0.0.1", port: 1, login: "admin" });
  await page.goto("/org/environments");
  const row = page.getByRole("listitem", { name: "build" });
  await row.getByRole("button", { name: "More for build" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();

  const dialog = page.getByRole("dialog", { name: "Edit environment" });
  await expect(dialog.getByLabel("User")).toHaveValue("admin");
  await expect(dialog.getByLabel("Port")).toHaveAttribute("readonly");
  await expect(dialog.getByLabel("Name")).toBeFocused();
  // A name another environment has is refused at the name.
  await dialog.getByLabel("Name").fill("LAB");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByLabel("Name")).toHaveAccessibleDescription(
    "An environment named LAB is already here",
  );
  await expect(dialog.getByLabel("Name")).toBeFocused();

  const description = [
    "Build box with Docker, Node 22 and our monorepo deps, for the test suite and type checks.",
    "",
    "Not for GPU work or anything that needs production data; training runs go elsewhere.",
    "",
    "Repos are cloned under ~/src. The pnpm store is warm, so installs are fast. Docker has 64 GB of disk; prune old images if a build runs out of space.",
  ].join("\n");
  await dialog.getByLabel("Name").fill("builder");
  await dialog.getByLabel("Description").fill(description);
  await expect(dialog.getByText(`${description.length} / 2,000`)).toBeVisible();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // The description is cut to two lines until opened, with its line breaks.
  const renamed = page.getByRole("listitem", { name: "builder" });
  await expect(renamed.getByText("admin@127.0.0.1:2222")).toBeVisible();
  await renamed.getByRole("button", { name: "Show more" }).click();
  await expect(renamed.getByText(/^Build box/)).toHaveCSS("white-space", "pre-wrap");
  await renamed.getByRole("button", { name: "Show less" }).click();
  await expect(renamed.getByRole("button", { name: "Show more" })).toBeVisible();
});
