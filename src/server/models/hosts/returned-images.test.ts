// Images a call gave back, as each wire carries them: the call's result, then a person's turn
// holding the images, which every provider takes.

import { describe, expect, it } from "vite-plus/test";

import { sendable } from "@/server/models/attachments.ts";
import type { ModelGateway, ModelMessage, ModelToken } from "@/server/models/gateway.ts";

import { createGeminiGateway } from "./google-gemini.ts";
import { createOpenAIKeyGateway } from "./openai-api.ts";
import { createCompatibleGateway } from "./openai-compatible.ts";

// Records each request's body and refuses it, so that only what was asked for is seen.
function refusingFetch() {
  const bodies: Record<string, unknown>[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push((await new Request(input, init).json()) as Record<string, unknown>);
    return Response.json({ message: "no" }, { status: 400 });
  }) as typeof fetch;
  return { fetchFn, bodies };
}

const data = new Uint8Array([137, 80, 78, 71]);

// A person's ask, the call it made and its result with an image, as the model is sent them.
async function returned() {
  const messages: ModelMessage[] = [
    { role: "user", text: "[Ada Lovelace] Draw" },
    {
      role: "assistant",
      text: "",
      toolCalls: [{ callId: "call_0", toolId: "pics.draw", input: {} }],
    },
    {
      role: "tool",
      results: [
        {
          callId: "call_0",
          toolId: "pics.draw",
          output: { ok: true, value: "[image image/png]" },
          files: [{ id: "f1", mediaType: "image/png", size: 4 }],
        },
      ],
    },
  ];
  return sendable(messages, true, async () => data);
}

async function ask(gateway: ModelGateway, token: ModelToken, model: string) {
  const events = gateway.stream(
    token,
    {
      model,
      instructions: "You are the agent.",
      messages: await returned(),
      maxSteps: 1,
      sessionId: "thread-1",
      tools: [{ id: "pics.draw", description: "Draw.", inputSchema: { type: "object" } }],
    },
    new AbortController().signal,
  );
  await expect(
    (async () => {
      for await (const _ of events);
    })(),
  ).rejects.toThrow();
}

const LABEL = "[Images returned by pics__draw]";

describe("images a call gave back", () => {
  it("follow the call's result as a user turn over OpenAI Chat Completions", async () => {
    const { fetchFn, bodies } = refusingFetch();
    await ask(
      createCompatibleGateway("openrouter", fetchFn),
      { access: "key", accountId: null },
      "lab-tune",
    );
    const messages = (bodies[0] as { messages: { role: string; content: unknown }[] }).messages;
    expect(messages.slice(-3).map((message) => message.role)).toEqual([
      "assistant",
      "tool",
      "user",
    ]);
    expect(messages.at(-1)!.content).toEqual([
      { type: "text", text: LABEL },
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw==" } },
    ]);
  });

  it("follow the call's result as a user turn over OpenAI Responses", async () => {
    const { fetchFn, bodies } = refusingFetch();
    await ask(createOpenAIKeyGateway(fetchFn), { access: "sk-key", accountId: null }, "gpt-5.5");
    const input = (bodies[0] as { input: { type?: string; role?: string; content?: unknown }[] })
      .input;
    expect(input.slice(-3).map((item) => item.type ?? item.role)).toEqual([
      "function_call",
      "function_call_output",
      "user",
    ]);
    expect(input.at(-1)).toMatchObject({
      role: "user",
      content: [
        { type: "input_text", text: LABEL },
        { type: "input_image", image_url: "data:image/png;base64,iVBORw==" },
      ],
    });
  });

  it("go with the call's result in one user turn over Gemini", async () => {
    const { fetchFn, bodies } = refusingFetch();
    await ask(createGeminiGateway(fetchFn), { access: "AIza-key", accountId: null }, "gemini-x");
    const contents = (bodies[0] as { contents: { role: string; parts: object[] }[] }).contents;
    expect(contents.map((content) => content.role)).toEqual(["user", "model", "user"]);
    expect(contents.at(-1)!.parts).toEqual([
      expect.objectContaining({ functionResponse: expect.anything() }),
      { text: LABEL },
      { inlineData: { mimeType: "image/png", data: "iVBORw==" } },
    ]);
  });
});
