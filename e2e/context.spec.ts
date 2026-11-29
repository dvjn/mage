import { expect, type Page, test } from "@playwright/test";

// Sign-ups are rate limited per client address; each person counts as their own client, in every
// worker running this file.
let client = 520;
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

function replies(page: Page) {
  return page.getByRole("log", { name: "Events" }).getByRole("article", {
    name: "Message from Agent",
  });
}

async function write(page: Page, text: string) {
  const box = page.getByLabel("Message", { exact: true });
  await box.fill(text);
  await expect(box).toHaveValue(text);
  await box.press("Enter");
  await expect(box).toHaveValue("");
}

async function idle(page: Page) {
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
}

function indicator(page: Page) {
  return page.getByRole("button", { name: /^Context:/ });
}

test("the composer shows the context used, and an estimate after a compaction", async ({
  page,
}) => {
  await signUp(page);
  await write(page, "Hello\n^usage 150000");
  await expect(replies(page).last()).toContainText("I have read 1 message,");
  await expect(indicator(page)).toHaveAccessibleName("Context: 150k of 200k used, 50k free");
  // It sits on the right, before Send.
  const ring = (await indicator(page).boundingBox())!;
  const model = (await page.getByRole("combobox", { name: "Model", exact: true }).boundingBox())!;
  const send = (await page.getByRole("button", { name: "Send", exact: true }).boundingBox())!;
  expect(ring.x).toBeGreaterThan(model.x + model.width);
  expect(ring.x).toBeLessThan(send.x);
  await idle(page);
  await write(page, "Second\n^usage 150000");
  // Hello, the notice the first reply left, and this.
  await expect(replies(page).last()).toContainText("I have read 3 messages,");
  await idle(page);

  // Past half used, the thread compacts from the indicator's details.
  await indicator(page).click();
  const details = page.getByRole("dialog");
  await expect(details).toHaveAccessibleName("75% of context used");
  await expect(details).toContainText("50k free of 200k");
  await details.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(details).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Compaction" })).toBeVisible();
  await idle(page);
  // The estimate stays until the next reply measures it.
  await expect(indicator(page)).toBeVisible();
  await write(page, "Again");
  await expect(replies(page).last()).toContainText("I have read");
  await expect(indicator(page)).toHaveAccessibleName(/, 200k free$/);
});

test("a model whose window is not known shows no context", async ({ page }) => {
  await signUp(page);
  await page.getByRole("button", { name: "Switch space" }).click();
  await page.getByRole("menuitem", { name: "Organization settings" }).click();
  await page
    .getByRole("navigation", { name: "Organization settings" })
    .getByRole("link", { name: "Model providers" })
    .click();
  await page.getByRole("button", { name: "Add provider" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("option", { name: /^Anthropic ·/ }).click();
  await dialog.getByLabel("API key").fill("sk-ant-demo-1234");
  await dialog.getByRole("button", { name: "Add key" }).click();
  await expect(dialog.getByRole("status")).toContainText("Connected");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.goto("/");
  await expect(page).toHaveURL(/\/s\/[^/]+$/);

  await page.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Echo Mini", exact: true }).click();
  await write(page, "Hello\n^usage 150000");
  await expect(replies(page).last()).toContainText("I have read 1 message,");
  await idle(page);
  await expect(indicator(page)).toHaveCount(0);
});

test("the agent is told as its context fills, and reads it with the next message", async ({
  page,
}) => {
  await signUp(page);
  await write(page, "Hello\n^usage 150000");
  await expect(replies(page).last()).toContainText("I have read 1 message,");
  const notice = page.getByRole("log", { name: "Events" }).getByText("Context 75% used");
  await expect(notice).toHaveText("Context 75% used: 150k of 200k, 50k free.");
  await idle(page);
  // Hello, the notice and this.
  await write(page, "Next");
  await expect(replies(page).last()).toContainText("I have read 3 messages,");
});

test("a thread too long for its model is compacted from the composer, and goes on", async ({
  page,
}) => {
  await signUp(page);
  await write(page, "Hello");
  await expect(replies(page).last()).toContainText("I have read 1 message,");
  await idle(page);
  // The composer gives way to the line as the run fails, with the text still in it.
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("Big\n^status 400 prompt is too long: 250000 tokens > 200000 maximum");
  await box.press("Enter");
  await expect(page.getByText("The thread is too long for the model.")).toBeVisible();
  await expect(page.getByText("Context full")).toBeVisible();
  // A model with a larger window can still be picked.
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(page.getByRole("group", { name: "Compaction" })).toBeVisible();
  await expect(page.getByText("Context full")).toHaveCount(0);
  await idle(page);
  await write(page, "Again");
  await expect(replies(page).last()).toContainText("I have read");
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the context notice wraps instead of being cut", async ({ page }) => {
    await signUp(page);
    await write(page, "Hello\n^usage 150000");
    const notice = page.getByRole("log", { name: "Events" }).getByText("Context 75% used");
    await expect(notice).toHaveText("Context 75% used: 150k of 200k, 50k free.");
    const fits = await notice.evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(fits).toBe(true);
    expect((await notice.boundingBox())!.height).toBeGreaterThan(24);
    await idle(page);
  });

  test("the full composer wraps, its pickers whole and Compact on the right", async ({ page }) => {
    await signUp(page);
    await write(page, "Hello");
    await expect(replies(page).last()).toContainText("I have read 1 message,");
    await idle(page);
    const box = page.getByLabel("Message", { exact: true });
    const big = "Big\n^status 400 prompt is too long: 250000 tokens > 200000 maximum";
    await box.fill(big);
    await expect(box).toHaveValue(big);
    await box.press("Enter");
    // The run fails first, then the composer gives way to the notice.
    await expect(page.getByText("The thread is too long for the model.")).toBeVisible();
    const notice = page.getByText("Context full", { exact: true });
    await expect(notice).toBeVisible();

    const compact = page.getByRole("button", { name: "Compact", exact: true });
    await expect(compact.locator("svg")).toBeVisible();
    const text = (await notice.boundingBox())!;
    const model = (await page.getByRole("combobox", { name: "Model", exact: true }).boundingBox())!;
    const effort = (await page.getByRole("combobox", { name: "Reasoning effort" }).boundingBox())!;
    const button = (await compact.boundingBox())!;
    // The pickers and Compact sit on a second line, under the notice, within the screen.
    for (const box of [model, effort, button]) {
      expect(box.y).toBeGreaterThan(text.y + text.height);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    expect(effort.x).toBeGreaterThan(model.x + model.width);
    expect(button.x).toBeGreaterThan(effort.x + effort.width);
    expect(button.x + button.width).toBeGreaterThan(390 - 40);
  });
});
