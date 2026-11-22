// The files people's messages carry, made ready for the model a request goes to. A model that takes
// images is sent the newest of them with their bytes, up to the most one request may carry by count
// and by size, counted over the whole request: what its first step sends and what each later step
// adds. Every other file is named in its message's text with why the model is not shown it.
// Messages with no files are passed on as they are, so a request without any is the same as before
// files existed.

import { MAX_IMAGE_BYTES_PER_REQUEST, MAX_IMAGES_PER_REQUEST } from "@/shared/files.ts";

import type { ModelFile, ModelMessage, ModelRequest } from "./gateway.ts";

// Why a file is not shown to the model.
const NOT_TAKEN = "this model does not take images";
const TOO_MANY = "too many images in this conversation";
const GONE = "unavailable";

function placeholder(file: ModelFile, why: string) {
  return `[Attached image: ${file.name ?? "Image"} (not shown: ${why})]`;
}

// What a request may still carry of images.
interface ImageBudget {
  images: number;
  bytes: number;
}

type Load = (id: string) => Promise<Uint8Array | null>;

// The request with its messages, and those each later step adds, made ready for the model.
export async function withFiles<R extends Pick<ModelRequest, "messages" | "beforeStep">>(
  request: R,
  takesImages: boolean,
  load: Load,
): Promise<R> {
  const budget = { images: MAX_IMAGES_PER_REQUEST, bytes: MAX_IMAGE_BYTES_PER_REQUEST };
  const { beforeStep } = request;
  return {
    ...request,
    messages: await sendable(request.messages, takesImages, load, budget),
    ...(beforeStep && {
      beforeStep: async () => sendable(await beforeStep(), takesImages, load, budget),
    }),
  };
}

// The messages made ready, taking what they show from the budget.
export async function sendable(
  messages: ModelMessage[],
  takesImages: boolean,
  load: Load,
  budget: ImageBudget = { images: MAX_IMAGES_PER_REQUEST, bytes: MAX_IMAGE_BYTES_PER_REQUEST },
): Promise<ModelMessage[]> {
  if (!messages.some((message) => message.role === "user" && message.files?.length)) {
    return messages;
  }
  // The newest images the budget leaves room for, newest first.
  const shown = new Set<ModelFile>();
  if (takesImages) {
    for (const message of messages.toReversed()) {
      if (message.role !== "user" || !message.files) continue;
      for (const file of message.files.toReversed()) {
        const size = file.size ?? 0;
        if (budget.images < 1 || size > budget.bytes) continue;
        shown.add(file);
        budget.images -= 1;
        budget.bytes -= size;
      }
    }
  }
  const loaded = new Map(
    await Promise.all([...shown].map(async (file) => [file, await load(file.id)] as const)),
  );
  return messages.map((message) => {
    if (message.role !== "user" || !message.files?.length) return message;
    const files: ModelFile[] = [];
    const lines: string[] = [];
    for (const file of message.files) {
      const data = loaded.get(file);
      if (data) files.push({ ...file, data });
      else {
        const why = !takesImages ? NOT_TAKEN : shown.has(file) ? GONE : TOO_MANY;
        lines.push(placeholder(file, why));
      }
    }
    const text = [message.text, ...lines].filter(Boolean).join("\n");
    return { role: "user", text, ...(files.length > 0 && { files }) };
  });
}
