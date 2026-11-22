import { expect, type Locator, type Page, test } from "@playwright/test";

// A 1×1 PNG, as a screenshot pasted from the clipboard would arrive.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PNG_BYTES = Buffer.from(PNG, "base64").length;

// Sign-ups are rate limited per client address; each journey counts as its own client.
let client = 10;
test.beforeEach(async ({ context }, testInfo) => {
  client += 1;
  await context.setExtraHTTPHeaders({
    "X-Forwarded-For": `192.1.${testInfo.parallelIndex}.${client}`,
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

// Pastes the image into the field, as the clipboard hands it over.
async function paste(field: Locator, name: string) {
  await field.evaluate(
    (element, { base64, name }) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], name, { type: "image/png" }));
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    },
    { base64: PNG, name },
  );
}

test("a pasted image is sent with the message, shown in the thread and read by the agent", async ({
  page,
}) => {
  await signUp(page);
  const field = page.getByLabel("Message", { exact: true });
  await paste(field, "chart.png");
  await expect(page.getByRole("img", { name: "chart.png" })).toBeVisible();
  await field.fill("What does this show?");
  await field.press("Enter");

  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  const events = page.getByRole("log", { name: "Events" });
  const image = events.getByRole("img", { name: "chart.png" });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await expect(events.getByText(`1 image: image/png, ${PNG_BYTES} bytes;`)).toBeVisible();
});
