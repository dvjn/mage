import { expect, type Locator, type Page, test } from "@playwright/test";

import { mcpServer } from "./servers.ts";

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

  // It opens full size, to download.
  await events.getByRole("button", { name: "View chart.png" }).click();
  const viewer = page.getByRole("dialog", { name: "chart.png" });
  const full = viewer.getByRole("img", { name: "chart.png" });
  await expect.poll(() => full.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  const downloading = page.waitForEvent("download");
  await viewer.getByRole("link", { name: "Download" }).click();
  expect((await downloading).suggestedFilename()).toBe("chart.png");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
});

// Adds a provider whose models are Echo, which takes images, and Echo Mini, which takes none, and
// has threads start on the one named.
async function provider(page: Page, model: "echo" | "echo-mini") {
  const api = (method: string, path: string, data?: object) =>
    page.request.fetch(`/api/v1${path}`, { method, data });
  const key = (await (
    await api("POST", "/connections", {
      host: "anthropic",
      method: "api_key",
      values: { apiKey: "sk-ant-demo-1234" },
    })
  ).json()) as { id: string };
  await api("PUT", "/settings/default-model", { ref: `${key.id}/${model}` });
  await page.reload();
}

// Drops the image, and any other files named, onto the element, as ones dragged from the desktop
// arrive.
async function drop(target: Locator, name: string, others: { name: string; type: string }[] = []) {
  await target.evaluate(
    (element, { base64, name, others }) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], name, { type: "image/png" }));
      for (const other of others) data.items.add(new File(["text"], other.name, other));
      element.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true }));
    },
    { base64: PNG, name, others },
  );
}

test("images are attached from the picker and dropped on the composer", async ({ page }) => {
  await signUp(page);
  await provider(page, "echo");
  const attach = page.getByRole("button", { name: "Attach images" });
  await expect(attach).toBeVisible();
  // It sits on the right, after the pickers and before Send.
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const model = await box(page.getByRole("combobox", { name: "Model", exact: true }));
  const clip = await box(attach);
  const send = await box(page.getByRole("button", { name: "Send", exact: true }));
  expect(clip.x).toBeGreaterThan(model.x + model.width);
  expect(clip.x + clip.width).toBeLessThanOrEqual(send.x);
  await page.getByLabel("Upload files").setInputFiles({
    name: "picked.png",
    mimeType: "image/png",
    buffer: Buffer.from(PNG, "base64"),
  });
  await expect(page.getByRole("img", { name: "picked.png" })).toBeVisible();
  const field = page.getByLabel("Message", { exact: true });
  // A file that is no image, dropped with one, is left out and said so.
  await drop(field, "dropped.png", [{ name: "notes.txt", type: "text/plain" }]);
  await expect(page.getByRole("img", { name: "dropped.png" })).toBeVisible();
  await expect(page.getByText("Only PNG, JPEG and WebP images")).toBeVisible();
  await field.fill("Both");
  await field.press("Enter");

  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  const events = page.getByRole("log", { name: "Events" });
  await expect(events.getByRole("img", { name: "picked.png" })).toBeVisible();
  await expect(events.getByRole("img", { name: "dropped.png" })).toBeVisible();
  await expect(events.getByText(/2 images: image\/png/)).toBeVisible();

  // Once the context is known it comes first, then attaching, then Send.
  const context = page.getByRole("button", { name: /^Context:/ });
  await expect(context).toBeVisible();
  const ring = await box(context);
  const after = await box(attach);
  expect(ring.x + ring.width).toBeLessThanOrEqual(after.x);
  expect(after.x + after.width).toBeLessThanOrEqual(
    (await box(page.getByRole("button", { name: "Send", exact: true }))).x,
  );
});

test("a model that takes no images offers no attaching and says so on a paste", async ({
  page,
}) => {
  await signUp(page);
  await provider(page, "echo-mini");
  const field = page.getByLabel("Message", { exact: true });
  await expect(field).toBeVisible();
  await expect(page.getByRole("button", { name: "Attach images" })).toHaveCount(0);
  await paste(field, "chart.png");
  await expect(page.getByText("This model does not take images")).toBeVisible();
  await expect(page.getByRole("img", { name: "chart.png" })).toHaveCount(0);
  await drop(field, "dropped.png");
  await expect(page.getByRole("img", { name: "dropped.png" })).toHaveCount(0);
  // Writing clears it.
  await field.fill("Hello");
  await expect(page.getByText("This model does not take images")).toHaveCount(0);

  // Picking a model that takes images brings attaching back.
  await page.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Echo", exact: true }).click();
  await expect(page.getByRole("button", { name: "Attach images" })).toBeVisible();

  // An image kept while switching back to a model that takes none is not uploaded or sent.
  let uploads = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/files") {
      uploads += 1;
    }
  });
  await page.getByLabel("Upload files").setInputFiles({
    name: "kept.png",
    mimeType: "image/png",
    buffer: Buffer.from(PNG, "base64"),
  });
  await expect(page.getByRole("img", { name: "kept.png" })).toBeVisible();
  await page.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Echo Mini", exact: true }).click();
  await expect(page.getByRole("button", { name: "Attach images" })).toHaveCount(0);
  await field.press("Enter");
  await expect(page.getByText("This model does not take images")).toBeVisible();
  await expect(page).not.toHaveURL(/\/t\//);
  await expect(page.getByRole("img", { name: "kept.png" })).toBeVisible();
  expect(uploads).toBe(0);
});

test("images a model's reply and a tool's result give back show in the thread", async ({
  page,
}) => {
  await signUp(page);
  const added = await page.request.post("/api/v1/org/mcp-servers", {
    data: { name: "Sketch", url: `${mcpServer}/sketch/mcp`, auth: { kind: "none" } },
  });
  expect(added.ok()).toBe(true);
  const field = page.getByLabel("Message", { exact: true });
  await field.fill("Draw me one\n^image");
  await field.press("Enter");
  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  const events = page.getByRole("log", { name: "Events" });
  await events.getByRole("button", { name: "View image" }).click();
  const viewer = page.getByRole("dialog", { name: "Image" });
  const full = viewer.getByRole("img", { name: "Image" });
  await expect.poll(() => full.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await page.keyboard.press("Escape");

  await field.fill('^tool mcp.sketch.draw {"what":"a cat"}');
  await field.press("Enter");
  // The tile shows under the call's line without opening it.
  const call = events.getByRole("button", { name: /^Sketch › Draw · Ran/ });
  await expect(call).toBeVisible();
  await expect(call).toHaveAttribute("aria-expanded", "false");
  await expect(events.getByRole("button", { name: "View image" })).toHaveCount(2);
  // The model reads the image the call gave back.
  await expect(events.getByText("1 image: image/png, 70 bytes;")).toBeVisible();

  // The call's image opens full size, to download under a name by its kind.
  await events.getByRole("button", { name: "View image" }).nth(1).click();
  await expect.poll(() => full.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  const download = viewer.getByRole("link", { name: "Download" });
  await expect(download).toHaveAttribute("href", /\/files\/[^/?]+\?(.*&)?download=/);
  const downloading = page.waitForEvent("download");
  await download.click();
  expect((await downloading).suggestedFilename()).toBe("image.png");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
});
