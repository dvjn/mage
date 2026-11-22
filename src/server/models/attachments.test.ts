import { describe, expect, it } from "vite-plus/test";

import { MAX_IMAGE_BYTES_PER_REQUEST, MAX_IMAGES_PER_REQUEST } from "@/shared/files.ts";

import { sendable, withFiles } from "./attachments.ts";
import type { ModelFile, ModelMessage } from "./gateway.ts";

const image = (id: string, size = 3): ModelFile => ({
  id,
  mediaType: "image/png",
  name: `${id}.png`,
  size,
});
const bytes = new Uint8Array([1, 2, 3]);

function loader(missing: string[] = []) {
  const asked: string[] = [];
  const load = async (id: string) => {
    asked.push(id);
    return missing.includes(id) ? null : bytes;
  };
  return { asked, load };
}

describe("sendable", () => {
  it("gives a model that takes images each file's bytes", async () => {
    const { load } = loader();
    const messages: ModelMessage[] = [{ role: "user", text: "Look", files: [image("a")] }];
    expect(await sendable(messages, true, load)).toEqual([
      { role: "user", text: "Look", files: [{ ...image("a"), data: bytes }] },
    ]);
  });

  it("names the files in the text for a model that takes none, without reading them", async () => {
    const { asked, load } = loader();
    const messages: ModelMessage[] = [{ role: "user", text: "Look", files: [image("a")] }];
    expect(await sendable(messages, false, load)).toEqual([
      {
        role: "user",
        text: "Look\n[Attached image: a.png (not shown: this model does not take images)]",
      },
    ]);
    expect(asked).toEqual([]);
  });

  it("shows the newest images up to the limit, naming the older ones", async () => {
    const { load } = loader();
    const messages: ModelMessage[] = Array.from({ length: MAX_IMAGES_PER_REQUEST + 1 }, (_, i) => ({
      role: "user",
      text: `${i}`,
      files: [image(`f${i}`)],
    }));
    const sent = await sendable(messages, true, load);
    expect(sent[0]).toEqual({
      role: "user",
      text: "0\n[Attached image: f0.png (not shown: too many images in this conversation)]",
    });
    expect(sent.slice(1).every((message) => message.role === "user" && message.files)).toBe(true);
  });

  it("keeps the bytes of the images shown within what one request may carry", async () => {
    const { load } = loader();
    const big = MAX_IMAGE_BYTES_PER_REQUEST / 2 + 1;
    const messages: ModelMessage[] = [
      { role: "user", text: "Old", files: [image("a", big)] },
      { role: "user", text: "New", files: [image("b", big), image("c", big)] },
    ];
    const sent = await sendable(messages, true, load);
    expect(sent.map((message) => (message.role === "user" ? message.files?.length : 0))).toEqual([
      undefined,
      1,
    ]);
  });

  it("counts the images later steps add against what the request may carry", async () => {
    const { load } = loader();
    const first: ModelMessage[] = Array.from({ length: MAX_IMAGES_PER_REQUEST - 1 }, (_, i) => ({
      role: "user",
      text: `${i}`,
      files: [image(`f${i}`)],
    }));
    const steered: ModelMessage[] = [
      { role: "user", text: "More", files: [image("old"), image("new")] },
    ];
    const request = await withFiles(
      { messages: first, beforeStep: async () => steered },
      true,
      load,
    );
    expect(request.messages.every((message) => message.role === "user" && message.files)).toBe(
      true,
    );
    expect(await request.beforeStep!()).toEqual([
      {
        role: "user",
        text: "More\n[Attached image: old.png (not shown: too many images in this conversation)]",
        files: [{ ...image("new"), data: bytes }],
      },
    ]);
  });

  it("names an image whose bytes are gone as unavailable", async () => {
    const { load } = loader(["a"]);
    const messages: ModelMessage[] = [{ role: "user", text: "", files: [image("a")] }];
    expect(await sendable(messages, true, load)).toEqual([
      { role: "user", text: "[Attached image: a.png (not shown: unavailable)]" },
    ]);
  });

  it("passes a conversation without files on as it is", async () => {
    const { asked, load } = loader();
    const messages: ModelMessage[] = [
      { role: "user", text: "Hi" },
      { role: "assistant", text: "Hello" },
    ];
    expect(await sendable(messages, true, load)).toBe(messages);
    expect(asked).toEqual([]);
  });
});
