import { describe, expect, it } from "vite-plus/test";

import {
  type ModelEvent,
  ModelError,
  type ModelRequest,
} from "@/server/capabilities/models/gateway.ts";

import { createCodexGateway } from "./openai-codex.ts";

const token = { access: "access-token", accountId: "account-1" };

// One Responses stream as the Codex backend sends it, as server-sent events.
function sse(events: object[]) {
  const body = events
    .map(
      (event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
    )
    .join("");
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

function reply(text: string[], usage = { input_tokens: 12, output_tokens: 4 }) {
  let sequence = 0;
  const next = () => (sequence += 1);
  return [
    {
      type: "response.created",
      sequence_number: next(),
      response: { id: "resp_1", created_at: 1760000000, model: "gpt-5.5" },
    },
    {
      type: "response.output_item.added",
      sequence_number: next(),
      output_index: 0,
      item: { type: "message", id: "msg_1", role: "assistant", content: [] },
    },
    ...text.map((delta) => ({
      type: "response.output_text.delta",
      sequence_number: next(),
      item_id: "msg_1",
      output_index: 0,
      content_index: 0,
      delta,
    })),
    {
      type: "response.output_item.done",
      sequence_number: next(),
      output_index: 0,
      item: {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: text.join(""), annotations: [] }],
      },
    },
    {
      type: "response.completed",
      sequence_number: next(),
      response: {
        id: "resp_1",
        created_at: 1760000000,
        model: "gpt-5.5",
        usage: {
          ...usage,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    },
  ];
}

// A reply that first reasons, with a summary in two parts.
function reasoned(summaries: string[][], text: string[]) {
  const [created, ...rest] = reply(text);
  let sequence = 100;
  const next = () => (sequence += 1);
  const item = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: null };
  return [
    created!,
    { type: "response.output_item.added", sequence_number: next(), output_index: 0, item },
    ...summaries.flatMap((deltas, summary_index) => [
      {
        type: "response.reasoning_summary_part.added",
        sequence_number: next(),
        item_id: "rs_1",
        output_index: 0,
        summary_index,
        part: { type: "summary_text", text: "" },
      },
      ...deltas.map((delta) => ({
        type: "response.reasoning_summary_text.delta",
        sequence_number: next(),
        item_id: "rs_1",
        output_index: 0,
        summary_index,
        delta,
      })),
      {
        type: "response.reasoning_summary_part.done",
        sequence_number: next(),
        item_id: "rs_1",
        output_index: 0,
        summary_index,
        part: { type: "summary_text", text: deltas.join("") },
      },
    ]),
    {
      type: "response.output_item.done",
      sequence_number: next(),
      output_index: 0,
      item: {
        ...item,
        encrypted_content: "secret",
        summary: summaries.map((deltas) => ({ type: "summary_text", text: deltas.join("") })),
      },
    },
    ...rest,
  ];
}

function recordingFetch(responses: Response[]) {
  const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({
      url: request.url,
      headers: request.headers,
      body: (await request.json()) as Record<string, unknown>,
    });
    const response = responses.shift();
    if (!response) throw new Error("no more responses");
    return response;
  }) as typeof fetch;
  return { fetchFn, requests };
}

const request: Omit<ModelRequest, "beforeStep"> = {
  model: "gpt-5.5",
  instructions: "You are the agent.",
  messages: [
    { role: "user", text: "[Ada Lovelace] How do engines compute?" },
    { role: "assistant", text: "With gears." },
    { role: "user", text: "[Grace Hopper] And looms?" },
  ],
  maxSteps: 5,
  sessionId: "thread-1",
};

async function collect(stream: AsyncIterable<ModelEvent>) {
  const events: ModelEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("Codex gateway", () => {
  it("asks the Codex backend the way the Codex CLI does", async () => {
    const { fetchFn, requests } = recordingFetch([sse(reply(["Punched", " cards."]))]);

    await collect(createCodexGateway(fetchFn).stream(token, request, new AbortController().signal));

    const [sent] = requests;
    expect(sent?.url).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(Object.fromEntries(sent!.headers)).toMatchObject({
      authorization: "Bearer access-token",
      "chatgpt-account-id": "account-1",
      originator: "mage",
      "openai-beta": "responses=experimental",
      "session-id": "thread-1",
      "thread-id": "thread-1",
      "x-client-request-id": "thread-1",
      "x-codex-routing-hint": "model=gpt-5.5",
    });
    expect(sent?.body).toMatchObject({
      model: "gpt-5.5",
      stream: true,
      store: false,
      instructions: "You are the agent.",
      include: ["reasoning.encrypted_content"],
      prompt_cache_key: "thread-1",
      input: [
        {
          role: "user",
          content: [{ type: "input_text", text: "[Ada Lovelace] How do engines compute?" }],
        },
        { role: "assistant", content: "With gears." },
        { role: "user", content: [{ type: "input_text", text: "[Grace Hopper] And looms?" }] },
      ],
    });
    // The backend refuses these.
    expect(sent?.body).not.toHaveProperty("max_output_tokens");
    expect(sent?.body).not.toHaveProperty("temperature");
    expect(JSON.stringify(sent?.body.input)).not.toContain('"system"');
  });

  it("ends the request with the model's tool search as a call of the search tool, with what it asked", async () => {
    const empty = reply([]);
    const [created, completed] = [empty[0], empty.at(-1)];
    const search = {
      type: "tool_search_call",
      id: "tsc_9",
      execution: "client",
      call_id: "call_9",
      arguments: { query: "notes" },
    };
    const { fetchFn } = recordingFetch([
      sse([
        created!,
        {
          type: "response.output_item.added",
          sequence_number: 2,
          output_index: 0,
          item: { ...search, status: "in_progress" },
        },
        {
          type: "response.output_item.done",
          sequence_number: 3,
          output_index: 0,
          item: { ...search, status: "completed" },
        },
        completed!,
      ]),
    ]);
    const searching = {
      ...request,
      model: "gpt-6-luna",
      tools: [{ id: "mcp.search", description: "Search.", inputSchema: { type: "object" } }],
      search: "mcp.search",
    };

    const events = await collect(
      createCodexGateway(fetchFn).stream(token, searching, new AbortController().signal),
    );

    expect(events).toContainEqual({
      type: "tool-call",
      callId: "call_9",
      toolId: "mcp.search",
      input: { query: "notes" },
    });
  });

  it("hands back the turn state a run's first request was given in its later ones, and only there", async () => {
    const turn = (state: string) => {
      const response = sse(reply(["Hi"]));
      response.headers.set("x-codex-turn-state", state);
      return response;
    };
    const { fetchFn, requests } = recordingFetch([
      turn("state-a"),
      turn("state-a2"),
      turn("state-b"),
      turn("state-a3"),
      turn("state-none"),
    ]);
    const gateway = createCodexGateway(fetchFn);
    const signal = new AbortController().signal;

    for (const runId of ["run-a", "run-a", "run-b", "run-a", undefined]) {
      await collect(gateway.stream(token, { ...request, ...(runId && { runId }) }, signal));
    }

    expect(requests.map((sent) => sent.headers.get("x-codex-turn-state"))).toEqual([
      null,
      "state-a",
      null,
      "state-a",
      null,
    ]);
  });

  it("asks a connection's proxy instead, with its headers added", async () => {
    const { fetchFn, requests } = recordingFetch([sse(reply(["Hi"]))]);
    const proxy = { baseUrl: "https://proxy.example.com/codex", headers: { "x-team": "blue" } };

    await collect(
      createCodexGateway(fetchFn).stream(
        { ...token, proxy },
        request,
        new AbortController().signal,
      ),
    );

    expect(requests[0]?.url).toBe("https://proxy.example.com/codex/responses");
    expect(Object.fromEntries(requests[0]!.headers)).toMatchObject({
      authorization: "Bearer access-token",
      "chatgpt-account-id": "account-1",
      "x-team": "blue",
    });
  });

  it("streams the reply as steps, deltas and usage", async () => {
    const { fetchFn } = recordingFetch([sse(reply(["Punched", " cards."]))]);

    const events = await collect(
      createCodexGateway(fetchFn).stream(token, request, new AbortController().signal),
    );

    expect(events).toEqual([
      { type: "step-start" },
      { type: "delta", text: "Punched" },
      { type: "delta", text: " cards." },
      { type: "step-end", usage: { inputTokens: 12, outputTokens: 4 } },
    ]);
  });

  it("asks a model that can think for the effort and a summary of its reasoning, and streams it", async () => {
    const { fetchFn, requests } = recordingFetch([
      sse(
        reasoned(
          [
            ["Gears", " turn."],
            ["Cards", " punch."],
          ],
          ["Both."],
        ),
      ),
    ]);

    const events = await collect(
      createCodexGateway(fetchFn).stream(
        token,
        { ...request, effort: "high" },
        new AbortController().signal,
      ),
    );

    expect(requests[0]?.body).toMatchObject({ reasoning: { effort: "high", summary: "auto" } });
    expect(events).toEqual([
      { type: "step-start" },
      { type: "reasoning", text: "Gears" },
      { type: "reasoning", text: " turn." },
      { type: "reasoning", text: "\n\nCards" },
      { type: "reasoning", text: " punch." },
      { type: "delta", text: "Both." },
      { type: "step-end", usage: { inputTokens: 12, outputTokens: 4 } },
    ]);
  });

  it("keeps the thread's first effort and tells a change in the conversation, where the model takes that", async () => {
    const { fetchFn, requests } = recordingFetch([sse(reply(["Hi"])), sse(reply(["Hi"]))]);
    const gateway = createCodexGateway(fetchFn);
    const changed: Omit<ModelRequest, "beforeStep"> = {
      ...request,
      effort: "high",
      firstEffort: "low",
      messages: [...request.messages, { role: "change", effort: "high" }],
    };
    const signal = new AbortController().signal;

    await collect(gateway.stream(token, { ...changed, model: "gpt-6" }, signal));
    await collect(gateway.stream(token, { ...changed, model: "gpt-5.2-codex" }, signal));

    const [updating, plain] = requests.map((sent) => sent.body) as Record<string, unknown>[];
    expect(updating?.reasoning).toMatchObject({ effort: "low" });
    expect((updating!.input as unknown[]).at(-1)).toEqual({
      type: "configuration_update",
      reasoning: { effort: "high" },
    });
    expect(plain?.reasoning).toMatchObject({ effort: "high" });
    expect(JSON.stringify(plain?.input)).not.toContain("configuration_update");
  });

  it("asks a model without an effort for no reasoning", async () => {
    const { fetchFn, requests } = recordingFetch([sse(reply(["Hi"]))]);

    await collect(createCodexGateway(fetchFn).stream(token, request, new AbortController().signal));

    expect(requests[0]?.body).not.toHaveProperty("reasoning");
  });

  it("throws what the backend says when it refuses the request", async () => {
    // A refusal that is not worth retrying.
    const refusal = new Response(
      JSON.stringify({
        error: {
          message: "Unsupported parameter: max_output_tokens",
          type: "invalid_request_error",
        },
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
    const { fetchFn } = recordingFetch([refusal, refusal.clone(), refusal.clone()]);

    await expect(
      collect(createCodexGateway(fetchFn).stream(token, request, new AbortController().signal)),
    ).rejects.toThrow(/max_output_tokens/);
  });

  it("reads a usage limit's reset from the backend's 429 and keeps its limit headers", async () => {
    const limited = () =>
      Response.json(
        {
          error: {
            type: "usage_limit_reached",
            message: "The usage limit has been reached",
            plan_type: "plus",
            resets_at: 1792000000,
          },
        },
        {
          status: 429,
          headers: {
            "retry-after": "0",
            "x-codex-primary-used-percent": "100",
            "x-codex-primary-window-minutes": "300",
            "x-codex-primary-reset-at": "1791990000",
            "cf-ray": "abc",
          },
        },
      );
    const { fetchFn } = recordingFetch([limited(), limited(), limited()]);

    const failed = await collect(
      createCodexGateway(fetchFn).stream(token, request, new AbortController().signal),
    ).catch((err: unknown) => err);

    expect(failed).toBeInstanceOf(ModelError);
    const { kind, resetsAt, detail } = failed as ModelError;
    expect(kind).toBe("limit");
    expect(resetsAt).toEqual(new Date(1792000000 * 1000));
    expect(detail.split("\n")).toEqual([
      "429 The usage limit has been reached",
      "retry-after: 0",
      "x-codex-primary-reset-at: 1791990000",
      "x-codex-primary-used-percent: 100",
      "x-codex-primary-window-minutes: 300",
    ]);
  });

  it("takes the reset of a used-up window when the body has none", async () => {
    const limited = () =>
      new Response(null, {
        status: 429,
        headers: {
          "retry-after": "0",
          "x-codex-primary-used-percent": "40",
          "x-codex-primary-reset-at": "1791990000",
          "x-codex-secondary-used-percent": "100",
          "x-codex-secondary-reset-at": "1792500000",
        },
      });
    const { fetchFn } = recordingFetch([limited(), limited(), limited()]);

    await expect(
      collect(createCodexGateway(fetchFn).stream(token, request, new AbortController().signal)),
    ).rejects.toThrow(
      expect.objectContaining({ kind: "limit", resetsAt: new Date(1792500000 * 1000) }),
    );
  });

  it.each([
    [401, "auth"],
    [400, "model"],
    [503, "network"],
  ])("sorts a %i refusal as a %s failure", async (status, kind) => {
    const message =
      kind === "model" ? "The 'gpt-x' model is not supported with a ChatGPT account." : "Nope";
    const refusal = () =>
      Response.json({ detail: message }, { status, headers: { "retry-after": "0" } });
    const { fetchFn } = recordingFetch([refusal(), refusal(), refusal()]);

    await expect(
      collect(createCodexGateway(fetchFn).stream(token, request, new AbortController().signal)),
    ).rejects.toThrow(
      expect.objectContaining({ kind, detail: `${status} ${message}\nretry-after: 0` }),
    );
  });

  it("stops when the signal aborts", async () => {
    const controller = new AbortController();
    const { fetchFn } = recordingFetch([sse(reply(["Punched", " cards."]))]);
    const events: ModelEvent[] = [];

    await expect(
      (async () => {
        for await (const event of createCodexGateway(fetchFn).stream(
          token,
          request,
          controller.signal,
        )) {
          events.push(event);
          if (event.type === "delta") controller.abort(new Error("stopped"));
        }
      })(),
    ).rejects.toThrow();
    expect(events.filter((event) => event.type === "step-end")).toEqual([]);
  });

  it("needs the ChatGPT account id", async () => {
    const { fetchFn, requests } = recordingFetch([]);

    await expect(
      collect(
        createCodexGateway(fetchFn).stream(
          { access: "a", accountId: null },
          request,
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow(/account id/);
    expect(requests).toEqual([]);
  });
});
