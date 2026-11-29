// The files a request's messages carry, made ready for the model it goes to: people's, and those
// the model's replies and its calls gave back. A model that takes images is sent the newest of them
// all with their bytes, up to the most one request may carry by count and by size, counted over the
// whole request: what its first step sends and what each later step adds. A file of a person's
// message that is not shown is named in its message's text with why. Those a reply or its calls
// gave back go to the model in a message of their own right after that turn, as every host takes a
// person's images and not all take them in a reply or a tool's result; one not shown is left out,
// as the result already names it, and so is one a notice carries from a background call. Messages
// with no files are passed on as they are, so a request without any is the same as before files
// existed.

import { MAX_IMAGE_BYTES_PER_REQUEST, MAX_IMAGES_PER_REQUEST } from "@/shared/files.ts";
import { wireToolName } from "@/shared/tools.ts";

import type { ModelFile, ModelMessage, ModelRequest } from "./gateway.ts";

// Why a file is not shown to the model.
const NOT_TAKEN = "this model does not take images";
const TOO_MANY = "too many images in this conversation";
const GONE = "unavailable";

// What heads the images a reply gave back, and those a call of the tool by this name did.
export const REPLY_IMAGES = "[Images from your reply]";
export function returnedBy(name: string) {
  return `[Images returned by ${name}]`;
}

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
  if (!messages.some((message) => filesIn(message).length > 0)) return messages;
  // The newest images the budget leaves room for, newest first.
  const shown = new Set<ModelFile>();
  if (takesImages) {
    for (const message of messages.toReversed()) {
      for (const file of filesIn(message).toReversed()) {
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
  const out: ModelMessage[] = [];
  // What the turn under way gave back that is shown, sent once the turn's messages are.
  let returned: { label: string; files: ModelFile[] }[] = [];
  const give = (label: string, files: readonly ModelFile[] | undefined, call?: string) => {
    const ready = (files ?? []).flatMap((file) => {
      const data = loaded.get(file);
      return data ? [{ ...file, data, ...(call && { call }) }] : [];
    });
    if (ready.length > 0) returned.push({ label, files: ready });
  };
  const flush = () => {
    if (returned.length === 0) return;
    out.push({
      role: "user",
      text: returned.map(({ label }) => label).join("\n"),
      files: returned.flatMap(({ files }) => files),
    });
    returned = [];
  };
  for (const message of messages) {
    if (message.role === "assistant") {
      flush();
      const { files, ...rest } = message;
      // A reply of only images says nothing once they are taken out, so it is left out.
      if (!files) out.push(message);
      else if (rest.text || rest.toolCalls?.length) out.push(rest);
      give(REPLY_IMAGES, files);
      if (!message.toolCalls?.length) flush();
      continue;
    }
    if (message.role === "tool") {
      const results = message.results.map((result) => {
        const { files, ...rest } = result;
        give(returnedBy(wireToolName(result.toolId)), files, result.callId);
        return files ? rest : result;
      });
      out.push(
        results.some((result, at) => result !== message.results[at])
          ? { ...message, results }
          : message,
      );
      flush();
      continue;
    }
    if (message.role !== "user" || !message.files?.length) {
      out.push(message);
      continue;
    }
    const files: ModelFile[] = [];
    const lines: string[] = [];
    for (const file of message.files) {
      const data = loaded.get(file);
      if (data) files.push({ ...file, data });
      else if (!file.returned) {
        const why = !takesImages ? NOT_TAKEN : shown.has(file) ? GONE : TOO_MANY;
        lines.push(placeholder(file, why));
      }
    }
    const text = [message.text, ...lines].filter(Boolean).join("\n");
    out.push({ role: "user", text, ...(files.length > 0 && { files }) });
  }
  flush();
  return out;
}

// The files a message carries, in order: a person's, a reply's, or its calls' results'.
function filesIn(message: ModelMessage): readonly ModelFile[] {
  switch (message.role) {
    case "user":
    case "assistant":
      return message.files ?? [];
    case "tool":
      return message.results.flatMap((result) => result.files ?? []);
    default:
      return [];
  }
}
