import { describe, expect, it } from "vite-plus/test";

import { sendable } from "@/server/capabilities/models/attachments.ts";
import type { ModelGateway, ModelMessage } from "@/server/capabilities/models/gateway.ts";

import { createGeminiGateway } from "./google-gemini.ts";
import { createVertexGateway } from "./google-vertex.ts";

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

// The contents of the request sent for these messages, their images made ready as for any host.
async function sent(
  messages: ModelMessage[],
  tools: string[],
  gateway: (fetchFn: typeof fetch) => ModelGateway = createGeminiGateway,
) {
  const { fetchFn, bodies } = refusingFetch();
  const events = gateway(fetchFn).stream(
    { access: "AIza-key", accountId: null },
    {
      model: "gemini-3-flash",
      instructions: "You are the agent.",
      messages: await sendable(messages, true, async () => data),
      maxSteps: 1,
      sessionId: "thread-1",
      tools: tools.map((id) => ({ id, description: "Draw.", inputSchema: { type: "object" } })),
    },
    new AbortController().signal,
  );
  await expect(
    (async () => {
      for await (const _ of events);
    })(),
  ).rejects.toThrow();
  return (bodies[0] as { contents: { role: string; parts: object[] }[] }).contents;
}

const image = (id: string) => ({ id, mediaType: "image/png", size: 4 });
const inline = { inlineData: { mimeType: "image/png", data: "iVBORw==" } };

const drawn: ModelMessage[] = [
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
        files: [image("f1")],
      },
    ],
  },
];

describe("Gemini gateway", () => {
  it("sends the images a call gave back inside its response, in one user turn", async () => {
    const contents = await sent(drawn, ["pics.draw"]);
    expect(contents.map((content) => content.role)).toEqual(["user", "model", "user"]);
    expect(contents.at(-1)!.parts).toEqual([
      {
        functionResponse: expect.objectContaining({ name: "pics__draw", parts: [inline] }),
      },
    ]);
  });

  it("on Vertex sends them inside the response too", async () => {
    const contents = await sent(drawn, ["pics.draw"], createVertexGateway);
    expect(contents.map((content) => content.role)).toEqual(["user", "model", "user"]);
    expect(contents.at(-1)!.parts).toEqual([
      {
        functionResponse: expect.objectContaining({ name: "pics__draw", parts: [inline] }),
      },
    ]);
  });

  it("keeps the result's text beside its images", async () => {
    const contents = await sent(drawn, ["pics.draw"]);
    expect(contents.at(-1)!.parts).toEqual([
      {
        functionResponse: expect.objectContaining({
          response: { name: "pics__draw", content: "[image image/png]" },
        }),
      },
    ]);
  });

  it("gives each call its own images, and a reply's follow the responses", async () => {
    const contents = await sent(
      [
        { role: "user", text: "[Ada Lovelace] Draw" },
        {
          role: "assistant",
          text: "",
          files: [image("r1")],
          toolCalls: [
            { callId: "call_0", toolId: "pics.draw", input: {} },
            { callId: "call_1", toolId: "pics.draw", input: {} },
            { callId: "call_2", toolId: "notes.add", input: {} },
          ],
        },
        {
          role: "tool",
          results: [
            {
              callId: "call_0",
              toolId: "pics.draw",
              output: { ok: true, value: 1 },
              files: [image("f1"), image("f2")],
            },
            {
              callId: "call_1",
              toolId: "pics.draw",
              output: { ok: true, value: 2 },
              files: [image("f3")],
            },
            { callId: "call_2", toolId: "notes.add", output: { ok: true, value: 3 } },
          ],
        },
      ],
      ["pics.draw", "notes.add"],
    );
    expect(contents.map((content) => content.role)).toEqual(["user", "model", "user"]);
    expect(contents.at(-1)!.parts).toEqual([
      { functionResponse: expect.objectContaining({ id: "call_0", parts: [inline, inline] }) },
      { functionResponse: expect.objectContaining({ id: "call_1", parts: [inline] }) },
      { functionResponse: expect.not.objectContaining({ parts: expect.anything() }) },
      { text: "[Images from your reply]" },
      inline,
    ]);
  });
});
