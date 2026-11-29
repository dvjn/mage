// A thinking Claude model in a tool loop must be sent its last reply's thinking back, signed:
// without it the API quietly turns thinking off for that request, and since thinking is part of
// the cached prefix, the requests of a run split between two caches and each new message re-sends
// most of the conversation. These requests are built offline from a thread's rows, as each step
// of a run would send them.

import { describe, expect, it } from "vite-plus/test";

import type { ModelGateway } from "@/server/capabilities/models/gateway.ts";
import { createAnthropicKeyGateway } from "@/server/capabilities/models/hosts/anthropic-api.ts";
import { createBedrockGateway } from "@/server/capabilities/models/hosts/amazon-bedrock.ts";
import { createOpenAIKeyGateway } from "@/server/capabilities/models/hosts/openai-api.ts";
import type { TranscriptRow } from "@/shared/transcript.ts";

import { contextOf } from "@/server/capabilities/agent/context.ts";

const ada = { kind: "user", userId: "u1", name: "Ada Lovelace" } as const;

// Records each request's body and refuses it, so that only what was asked for is seen.
function refusingFetch() {
  const bodies: Body[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push((await new Request(input, init).json()) as Body);
    return Response.json({ message: "no" }, { status: 400 });
  }) as typeof fetch;
  return { fetchFn, bodies };
}

type Block = Record<string, unknown>;
type Body = { thinking?: unknown; messages: { role: string; content: Block[] }[] };

// A thread where the agent thought, then renamed it, the rename's result in; then, at `noticed`,
// a notice it took in.
function thread(noticed: boolean): TranscriptRow[] {
  const rows = [
    { kind: "human", id: "h1", seq: 1, author: ada, postedAt: "", text: "Rename it", quiet: false },
    {
      kind: "agent",
      id: "a2",
      seq: 2,
      runId: "r1",
      model: null,
      startedAt: "",
      text: "",
      reasoning: "Gears turn.\n\nLooms",
      signed: [
        { text: "Gears turn.", signature: "sig-1" },
        { text: "", redacted: "opaque" },
        { text: "Looms", signature: "sig-2" },
      ],
      thoughtMs: null,
      status: "completed",
      usage: null,
      retried: false,
    },
    {
      kind: "tool",
      id: "call-1",
      seq: 3,
      runId: "r1",
      messageId: "a2",
      toolId: "thread.rename",
      input: { title: "Engines" },
      risk: "normal",
      waits: false,
      requestedAt: "",
      state: "completed",
      decision: null,
      output: { ok: true, value: { title: "Engines" } },
      ms: 3,
    },
    ...(noticed
      ? [
          {
            kind: "notice",
            id: "n4",
            seq: 4,
            postedAt: "",
            type: "message",
            from: { threadId: "t2", name: "Researcher", main: false },
            text: "Done.",
            influence: [],
          },
        ]
      : []),
  ];
  return rows as unknown as TranscriptRow[];
}

// The body each gateway sends for the thread's rows.
async function bodyOf(gateway: ModelGateway, token: object, model: string, rows: TranscriptRow[]) {
  const { messages } = contextOf(rows);
  const events = gateway.stream(
    { access: "key", accountId: null, ...token },
    { model, instructions: "SYSTEM", messages, maxSteps: 1, sessionId: "t1", effort: "medium" },
    new AbortController().signal,
  );
  try {
    for await (const _ of events);
  } catch {}
}

// A block as it is cached: without its breakpoint, which moves to each request's end.
function cached(block: Block) {
  const { cache_control: _mark, ...rest } = block;
  return rest;
}

const claude = [
  ["the Anthropic API", createAnthropicKeyGateway, {}, "claude-haiku-4-5"],
  [
    "Bedrock",
    createBedrockGateway,
    { settings: { region: "us-east-1" } },
    "global.anthropic.claude-haiku-4-5-20251001-v1:0",
  ],
] as const;

describe.each(claude)("Claude's thinking through %s", (_name, gatewayOf, token, model) => {
  it("goes back signed, ahead of the reply's calls, and keeps the prefix past a notice", async () => {
    const { fetchFn, bodies } = refusingFetch();
    const gateway = gatewayOf(fetchFn);

    await bodyOf(gateway, token, model, thread(false));
    await bodyOf(gateway, token, model, thread(true));

    const [loop, after] = bodies as [Body, Body];
    expect(loop.thinking).toMatchObject({ type: "enabled" });
    expect(loop.messages[1]).toMatchObject({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Gears turn.", signature: "sig-1" },
        { type: "redacted_thinking", data: "opaque" },
        { type: "thinking", thinking: "Looms", signature: "sig-2" },
        { type: "tool_use", id: "call-1", input: { title: "Engines" } },
      ],
    });
    // The request after the notice starts as the loop's did, thinking and all.
    const blocks = (body: Body) =>
      body.messages.flatMap((message) => message.content.map((block) => cached(block)));
    expect(blocks(after).slice(0, blocks(loop).length)).toEqual(blocks(loop));
    expect(after.thinking).toEqual(loop.thinking);
  });
});

describe("Other providers", () => {
  it("are sent no reasoning Claude signed", async () => {
    const { fetchFn, bodies } = refusingFetch();

    await bodyOf(createOpenAIKeyGateway(fetchFn), {}, "gpt-5.5", thread(false));

    expect(JSON.stringify(bodies[0])).not.toMatch(/sig-1|opaque|Gears/);
  });
});
