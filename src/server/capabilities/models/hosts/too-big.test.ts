// Requests too long for the model's context window, as each host refuses them, sorted as one kind;
// and refusals that only look alike, which are not. The shapes are the providers' as their docs and
// SDKs give them.

import { APICallError, StreamProviderError } from "ai";
import { describe, expect, it } from "vite-plus/test";

import { ModelError } from "@/server/capabilities/models/gateway.ts";

import { modelErrorOf } from "./ai-sdk-stream.ts";

const provider = { explains: () => false };

function refusal(status: number, body: unknown) {
  return new APICallError({
    message: `Refused with ${status}`,
    url: "https://provider.example/v1",
    requestBodyValues: {},
    statusCode: status,
    responseHeaders: {},
    responseBody: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function kindOf(error: unknown) {
  const sorted = modelErrorOf(error, provider);
  return sorted instanceof ModelError ? sorted.kind : null;
}

describe("a request too long for the model", () => {
  const tooBig: [string, unknown][] = [
    [
      "Anthropic",
      refusal(400, {
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "prompt is too long: 250000 tokens > 200000 maximum",
        },
      }),
    ],
    [
      "Anthropic, older models",
      refusal(400, {
        type: "error",
        error: {
          type: "invalid_request_error",
          message:
            "input length and `max_tokens` exceed context limit: 198000 + 8192 > 200000, decrease input length or `max_tokens` and try again",
        },
      }),
    ],
    [
      "Anthropic, a body over its size",
      refusal(413, {
        type: "error",
        error: {
          type: "request_too_large",
          message: "Request exceeds the maximum allowed number of bytes.",
        },
      }),
    ],
    [
      "OpenAI's Responses API",
      refusal(400, {
        error: {
          message:
            "Your input exceeds the context window of this model. Please adjust your input and try again.",
          type: "invalid_request_error",
          param: "input",
          code: "context_length_exceeded",
        },
      }),
    ],
    [
      "OpenAI's Responses API, as a stream's error event",
      {
        type: "error",
        error: {
          type: "invalid_request_error",
          code: "context_length_exceeded",
          message: "Your input exceeds the context window of this model.",
        },
      },
    ],
    [
      "OpenAI's Responses API, as a flat stream error event",
      {
        type: "error",
        code: "context_length_exceeded",
        message: "Your input exceeds the context window of this model.",
      },
    ],
    [
      "OpenAI's Responses API, as a failed response",
      {
        type: "response.failed",
        response: {
          id: "resp_1",
          status: "failed",
          error: {
            code: "context_length_exceeded",
            message: "Your input exceeds the context window of this model.",
          },
        },
      },
    ],
    [
      "OpenAI's chat API, vLLM and OpenRouter",
      refusal(400, {
        error: {
          message:
            "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens. Please reduce the length of the messages.",
          type: "invalid_request_error",
          param: "messages",
          code: "context_length_exceeded",
        },
      }),
    ],
    [
      "DeepSeek and Mistral, with no code",
      refusal(400, {
        error: {
          message:
            "This model's maximum context length is 65536 tokens. However, you requested 70000 tokens.",
          type: "invalid_request_error",
        },
      }),
    ],
    [
      "xAI",
      refusal(400, {
        code: "Client specified an invalid argument",
        error:
          "This model's maximum prompt length is 131072 but the request contains 140000 tokens.",
      }),
    ],
    [
      "llama.cpp",
      refusal(400, {
        error: {
          code: 400,
          message: "the request exceeds the available context size, try increasing it",
          type: "exceed_context_size_error",
        },
      }),
    ],
    [
      "Groq and Cerebras",
      refusal(400, {
        error: {
          message: "Please reduce the length of the messages or completion.",
          type: "invalid_request_error",
          param: "messages",
        },
      }),
    ],
    [
      "Gemini",
      refusal(400, {
        error: {
          code: 400,
          message:
            "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
          status: "INVALID_ARGUMENT",
        },
      }),
    ],
    ["Bedrock", refusal(400, { message: "Input is too long for requested model." })],
    [
      "Bedrock, with the input's tokens",
      refusal(400, { message: "Input Tokens Exceeded: 210000 > 200000" }),
    ],
    [
      "Bedrock, over a stream that lost the exception's name",
      new Error("Input is too long for requested model."),
    ],
    [
      "GPT on Bedrock",
      refusal(400, {
        message:
          "The model returned the following errors: Your input exceeds the context window of this model. Please adjust your input and try again.",
      }),
    ],
    [
      "GPT on Bedrock, over Converse's stream",
      new StreamProviderError({
        message:
          "The model returned the following errors: Your input exceeds the context window of this model. Please adjust your input and try again.",
        type: "validationException",
        statusCode: 400,
        isRetryable: false,
        data: {},
      }),
    ],
    [
      "Claude on Bedrock",
      refusal(400, { message: "prompt is too long: 210000 tokens > 200000 maximum" }),
    ],
    [
      "any host, a body over its size",
      refusal(413, "<html><body>Request Entity Too Large</body></html>"),
    ],
  ];

  it.each(tooBig)("is sorted as too big for the context: %s", (_name, error) => {
    expect(kindOf(error)).toBe("context");
  });

  it("keeps what a failed response said", () => {
    const sorted = modelErrorOf(tooBig[6]![1], provider);
    expect(sorted.message).toBe(
      "context_length_exceeded: Your input exceeds the context window of this model.",
    );
  });
});

describe("a refusal that only looks like one too long", () => {
  it("is a limit when it is a quota or a throttle about tokens", () => {
    expect(
      kindOf(
        refusal(429, {
          error: {
            message:
              "Rate limit reached for gpt-5 on tokens per min (TPM): Limit 30000, Used 29000, Requested 5000. Please reduce the length of the messages.",
            type: "tokens",
            code: "rate_limit_exceeded",
          },
        }),
      ),
    ).toBe("limit");
    expect(
      kindOf(refusal(429, { message: "Too many tokens, please wait before trying again." })),
    ).toBe("limit");
    expect(
      kindOf({
        type: "error",
        error: { code: "rate_limit_exceeded", message: "maximum context length of quota reached" },
      }),
    ).toBe("limit");
  });

  it("is another model, or not sorted, for a missing model or too many output tokens", () => {
    expect(
      kindOf(
        refusal(400, { error: { message: "model not found", type: "invalid_request_error" } }),
      ),
    ).toBe("model");
    expect(
      kindOf(
        refusal(400, {
          type: "error",
          error: {
            type: "invalid_request_error",
            message:
              "max_tokens: 100000 > 64000, which is the maximum allowed number of output tokens",
          },
        }),
      ),
    ).toBeNull();
    expect(kindOf(refusal(404, { error: { message: "maximum context length" } }))).toBe("model");
  });

  // Bedrock's Converse stream, as its exceptions come for GPT models. A request over the model's
  // window and one with a broken image are refused in the same words, so they say nothing of size.
  function bedrockException(type: string, statusCode: number, message: string) {
    return new StreamProviderError({
      message,
      type,
      statusCode,
      isRetryable: statusCode !== 400,
      data: { [type]: { message } },
    });
  }

  it("is the network or a limit when Bedrock's stream is unavailable or throttled", () => {
    expect(
      kindOf(
        bedrockException(
          "serviceUnavailableException",
          503,
          "Bedrock is unable to process your request.",
        ),
      ),
    ).toBe("network");
    expect(kindOf(bedrockException("throttlingException", 429, "Too many requests."))).toBe(
      "limit",
    );
  });

  it("is not sorted when Bedrock's stream says only that the request is not valid", () => {
    expect(
      kindOf(
        bedrockException(
          "validationException",
          400,
          "The model returned the following errors: The provided request is not valid",
        ),
      ),
    ).toBeNull();
  });
});
