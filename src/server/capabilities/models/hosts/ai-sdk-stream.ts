// Streams a reply with the AI SDK from a provider's language model, turns the SDK's stream parts
// into our model events, and sorts the provider's failures into our error kinds, with what the
// provider said and the response headers that explain a limit. Tools go to the model without a way
// to run them, so a step that calls any ends the request with its calls; their ids become names
// providers accept, and back. Tools go in the order given. What changed in the thread at a point in
// its conversation goes there as a system message to a provider that takes it so, and otherwise
// into the request's own settings. A provider that turns tools on from a search's results is given
// back, by each search, the tools it found or turned on, so the tools sent stay the same; one with a
// tool search of its own is offered it in place of the request's search tool. Calls come back by
// tool id whether the tool was sent or a search's result loaded it. For a provider that caches
// a prompt only up to where it is marked, the request is marked after its tools and system prompt,
// at the agent's last reply and at its last message. A request for an answer only keeps its tools,
// and is sent with no tool to be chosen only where that keeps the provider's prompt cache. A
// provider that must be sent its reasoning back gives out each block signed as it ends, and is
// sent replies' signed blocks back ahead of their answers.

import {
  APICallError,
  isStepCount,
  jsonSchema,
  type Instructions,
  type JSONSchema7,
  type LanguageModel,
  RetryError,
  type ModelMessage as SdkMessage,
  StreamProviderError,
  streamText,
  type Tool,
  type ToolResultPart,
  type ToolSet,
} from "ai";

import { modelTelemetry } from "@/server/platform/kernel/tracing.ts";
import { providerUsage } from "@/server/capabilities/models/usage.ts";
import { wireToolName } from "@/shared/tools.ts";
import {
  type ModelChange,
  type ModelErrorKind,
  type ModelEvent,
  ModelError,
  type ModelMessage,
  type ModelReasoning,
  type ModelRequest,
  type ModelTool,
  type ModelToolResult,
} from "@/server/capabilities/models/gateway.ts";

type ProviderOptions = NonNullable<Parameters<typeof streamText>[0]["providerOptions"]>;

// How a provider takes what changed in a thread inside its conversation, so that the request's
// start stays as it was: each change as an empty system message, and, for one that turns tools on
// so, the searchable tools all declared from the first request, each left out until turned on.
export interface InlineChanges {
  // What declares a tool left out until a change turns it on.
  deferred?: ProviderOptions;
  // The options of the system message that tells the change, its tools by their names for the
  // provider; null for a change it does not take so.
  message(change: ModelChange): ProviderOptions | null;
}

type ToolOutput = ToolResultPart["output"];

// How a provider turns tools on from the results of the request's search tool, so that the tools
// sent stay the same: what a search gives back, from its own result and the tools it turned on,
// which the provider adds where the conversation has them. A provider may declare the searchable
// tools from the first request, each left out until a search turns it on, and may take the search
// tool as a tool of its own, whose calls still end the request to be run by whoever asked, with each
// call's input as that tool takes it and back, and the options a call is sent back with.
export interface ToolSearch {
  output(result: ModelToolResult["output"], tools: ModelTool[]): ToolOutput;
  deferred?: ProviderOptions;
  tool?(search: ModelTool): Tool;
  input?(callId: string, input: unknown): unknown;
  inputOf?(input: unknown): unknown;
  callOptions?(callId: string): ProviderOptions;
}

// The search for a request to a provider that turns tools on from its results: the search tool, the
// searchable tools by id, the tools each search found or turned on, by its call, and those turned on
// by a call the messages no longer hold, which are sent with the request's tools instead.
interface Searched {
  search: ToolSearch;
  toolId: string;
  byId: Map<string, ModelTool>;
  loaded: Map<string, string[]>;
  left: string[];
}

// The messages for a provider that turns tools on from a search's results, with the tools a change
// turned on given to the search whose result came before it, since the last reply, and left out of
// the change; any other turned on are kept apart to be sent with the request's tools.
function bySearch(request: ModelRequest, search: ToolSearch, toolId: string) {
  const searched: Searched = {
    search,
    toolId,
    byId: new Map((request.searchable ?? []).map((tool) => [tool.id, tool])),
    loaded: new Map(),
    left: [],
  };
  const messages: ModelMessage[] = [];
  let last: string | undefined;
  for (const message of request.messages) {
    if (message.role === "assistant") last = undefined;
    if (message.role === "tool") {
      const found = message.results.find((result) => result.toolId === toolId);
      if (found) {
        last = found.callId;
        searched.loaded.set(last, [...(found.tools ?? [])]);
      }
    }
    if (message.role === "change" && message.tools) {
      if (last) searched.loaded.get(last)!.push(...message.tools);
      else searched.left.push(...message.tools);
      if (message.effort) messages.push({ role: "change", effort: message.effort });
      continue;
    }
    messages.push(message);
  }
  return { searched, messages };
}

// What one provider's error responses carry beyond the status and body.
export interface ProviderErrors {
  // Whether a response header (lower case) helps explain the failure.
  explains(name: string): boolean;
  // When the limit that refused the request resets, from the provider's own headers or body.
  resetsAt?(headers: Record<string, string>, body: unknown, now: Date): Date | null;
}

// A tool's name for the model as a function name providers accept.
export function toolName(id: string) {
  return wireToolName(id);
}

// What a call gave back, as the AI SDK takes it.
export function toolOutput(output: ModelToolResult["output"]): ToolOutput {
  return output.ok
    ? { type: "json", value: (output.value ?? null) as never }
    : { type: "error-text", value: output.error };
}

// What a call gave back with the images it carries inside it, for a host whose adapter puts them
// there; the provider sends them as the result's own parts.
function resultOutput(result: ModelToolResult): ToolOutput {
  const files = (result.files ?? []).flatMap((file) =>
    file.data
      ? [
          {
            type: "file" as const,
            data: { type: "data" as const, data: file.data },
            mediaType: file.mediaType,
          },
        ]
      : [],
  );
  if (files.length === 0) return toolOutput(result.output);
  const value = result.output.ok ? result.output.value : result.output.error;
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return { type: "content", value: [{ type: "text", text }, ...files] };
}

// Changes next to each other, told as one.
function joined(messages: ModelMessage[]) {
  const out: ModelMessage[] = [];
  for (const message of messages) {
    const last = out.at(-1);
    if (message.role === "change" && last?.role === "change") {
      const tools = [...(last.tools ?? []), ...(message.tools ?? [])];
      const effort = message.effort ?? last.effort;
      out[out.length - 1] = {
        role: "change",
        ...(tools.length > 0 && { tools }),
        ...(effort && { effort }),
      };
    } else {
      out.push(message);
    }
  }
  return out;
}

// The reasoning a reply signed, ahead of its answer, under the key of the provider it goes back to.
function reasoningSent(reasoning: ModelReasoning[], key: string) {
  return reasoning.flatMap((block) => {
    const signed = block.signature
      ? { signature: block.signature }
      : block.redacted
        ? { redactedData: block.redacted }
        : null;
    if (!signed) return [];
    return [{ type: "reasoning" as const, text: block.text, providerOptions: { [key]: signed } }];
  });
}

// The messages as the AI SDK takes them; changes only for a provider that takes them inline, the
// search's calls and results as a provider's own tool search takes them, and replies' signed
// reasoning only for a provider that is sent it back, under `signed`, its key.
function sdkMessages(
  messages: ModelMessage[],
  changes?: InlineChanges,
  searched?: Searched,
  signed?: string,
): SdkMessage[] {
  return joined(messages).flatMap((message): SdkMessage[] => {
    switch (message.role) {
      case "change": {
        if (!changes) return [];
        const { role: _role, tools, ...change } = message;
        const providerOptions = changes.message({
          ...change,
          ...(tools && { tools: tools.map(toolName) }),
        });
        return providerOptions ? [{ role: "system", content: "", providerOptions }] : [];
      }
      case "user": {
        // Files reach a host only with their bytes.
        const files = (message.files ?? []).flatMap((file) =>
          file.data ? [{ type: "file" as const, data: file.data, mediaType: file.mediaType }] : [],
        );
        if (files.length === 0) return [{ role: "user", content: message.text }];
        const text = message.text ? [{ type: "text" as const, text: message.text }] : [];
        return [{ role: "user", content: [...text, ...files] }];
      }
      case "assistant": {
        const calls = (message.toolCalls ?? []).map((call) => ({
          type: "tool-call" as const,
          toolCallId: call.callId,
          toolName: toolName(call.toolId),
          input:
            searched && call.toolId === searched.toolId && searched.search.input
              ? searched.search.input(call.callId, call.input)
              : call.input,
          ...(searched &&
            call.toolId === searched.toolId &&
            searched.search.callOptions && {
              providerOptions: searched.search.callOptions(call.callId),
            }),
        }));
        const reasoning =
          signed && message.reasoning ? reasoningSent(message.reasoning, signed) : [];
        const text = message.text ? [{ type: "text" as const, text: message.text }] : [];
        return [{ role: "assistant", content: [...reasoning, ...text, ...calls] }];
      }
      case "tool": {
        const results = message.results.map((result) => ({
          type: "tool-result" as const,
          toolCallId: result.callId,
          toolName: toolName(result.toolId),
          output:
            searched && result.toolId === searched.toolId
              ? searchOutput(searched, result)
              : resultOutput(result),
        }));
        return [{ role: "tool", content: results }];
      }
    }
  });
}

// What a search gives back to a provider that turns tools on from it, with the tools it found or
// turned on, those already on among them, so a repeated search still gives them.
function searchOutput(searched: Searched, result: ModelToolResult) {
  const tools = [...new Set(searched.loaded.get(result.callId))]
    .filter((id) => !searched.left.includes(id))
    .flatMap((id) => searched.byId.get(id) ?? []);
  return searched.search.output(result.output, tools);
}

// The tools sent, in order: `tools`, then, for a provider that turns tools on in the conversation or
// from a search's results and declares them, every searchable tool, left out until turned on, but
// those turned on by a search the messages no longer hold; for one that does not declare them,
// only those; and for any other those turned on.
function toolsSent(request: ModelRequest, changes?: InlineChanges, searched?: Searched) {
  const searchable = request.searchable ?? [];
  const tools = (request.tools ?? []).map((tool) => ({ tool, providerOptions: undefined }));
  if (searched) {
    const left = new Set(searched.left);
    const { deferred } = searched.search;
    const declared = deferred ? searchable : searchable.filter((tool) => left.has(tool.id));
    return [
      ...tools,
      ...declared.map((tool) => ({
        tool,
        providerOptions: left.has(tool.id) ? undefined : deferred,
      })),
    ];
  }
  const deferred = changes?.deferred;
  if (deferred) {
    return [...tools, ...searchable.map((tool) => ({ tool, providerOptions: deferred }))];
  }
  const byId = new Map(searchable.map((tool) => [tool.id, tool]));
  const on = (request.toolsOn ?? []).flatMap((id) => byId.get(id) ?? []);
  return [...tools, ...on.map((tool) => ({ tool, providerOptions: undefined }))];
}

// The messages with a cache breakpoint at the agent's last reply, where the conversation's previous
// request ended, so that its cache is found however many messages came since, and at the last
// message, so that the next request finds this one's. A change is no place a provider caches, so
// the message before it takes the mark.
function marked(messages: SdkMessage[], cache: ProviderOptions): SdkMessage[] {
  const last = messages.findLastIndex((message) => message.role !== "system");
  const reply = messages.findLastIndex(
    (message, index) => message.role === "assistant" && index < last,
  );
  return messages.map((message, index) =>
    index === last || index === reply
      ? ({ ...message, providerOptions: { ...message.providerOptions, ...cache } } as SdkMessage)
      : message,
  );
}

// The system prompt with a cache breakpoint after it, which caches the tools before it too.
function markedSystem(system: Instructions, cache: ProviderOptions): Instructions {
  const blocks =
    typeof system === "string" ? [{ role: "system" as const, content: system }] : [system].flat();
  return blocks.map((block, index) =>
    index === blocks.length - 1
      ? { ...block, providerOptions: { ...block.providerOptions, ...cache } }
      : block,
  );
}

function parseJson(body: string | undefined): unknown {
  if (!body) return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

function fieldOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

// The error an error body or stream event holds: under `error`, or, for a response that failed
// mid-stream, under its response.
function errorIn(parsed: unknown) {
  return fieldOf(parsed, "error") ?? fieldOf(fieldOf(parsed, "response"), "error");
}

// The provider's own explanation from an error body, when it gives one.
function providerMessage(body: string | undefined, parsed: unknown) {
  if (!body) return undefined;
  const found = [errorIn(parsed), fieldOf(parsed, "detail"), fieldOf(parsed, "message")]
    .map((value) => (typeof value === "string" ? value : fieldOf(value, "message")))
    .find((value): value is string => typeof value === "string" && value.length > 0);
  return found ?? body.slice(0, 300);
}

// The error's type and code, as providers name them in error bodies and stream error events; a
// stream event's own type, "error", says nothing.
function errorCode(parsed: unknown) {
  const error = errorIn(parsed) ?? parsed;
  return [fieldOf(error, "type"), fieldOf(error, "code")]
    .filter((value): value is string => typeof value === "string" && value !== "error")
    .join(" ");
}

// What providers, and the hosts that relay them, say of a request too long for the model's
// context window: one list for all, since a host serving many makers passes on their words.
const TOO_BIG_CODE = /context_length_exceeded|exceed_context_size|request_too_large/;
const TOO_BIG_TEXT = new RegExp(
  [
    // Anthropic, on its own API and every host.
    "prompt is too long",
    "input length and `?max_tokens`? exceed context limit",
    // OpenAI's Responses API.
    "exceeds the context window",
    // OpenAI's chat API, vLLM, OpenRouter, DeepSeek and Mistral; Bedrock.
    "maximum context length",
    // xAI.
    "maximum prompt length",
    // llama.cpp.
    "exceeds the available context size",
    // Groq and Cerebras.
    "reduce the length of the messages",
    // Gemini.
    "input token count.*exceeds the maximum number of tokens",
    // Bedrock.
    "input is too long",
    "input tokens exceeded",
  ].join("|"),
  "i",
);

// Whether a refusal is of a request too long for the model's context window. Only a refusal of the
// request itself, or a stream's error, which has no status: a limit's words mention tokens too.
function tooBig(status: number | undefined, code: string, message: string) {
  // A body larger than the provider takes, whatever it says.
  if (status === 413) return true;
  if (status !== undefined && status !== 400 && status !== 413 && status !== 422) return false;
  if (kindOfCode(code) === "limit") return false;
  return TOO_BIG_CODE.test(code) || TOO_BIG_TEXT.test(message);
}

// A Retry-After header in seconds or as an HTTP date.
function retryAfter(headers: Record<string, string>, now: Date) {
  const value = headers["retry-after"];
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return new Date(now.getTime() + seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : new Date(at);
}

// A refusal on policy grounds, which a provider may send as a 403 though the sign-in works.
const POLICY_REFUSAL = /polic(y|ies)|terms of (use|service)|safety/i;

function kindOfStatus(status: number, message: string, code: string): ModelErrorKind | null {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "limit";
  if (status === 404) return "model";
  if ((status === 400 || status === 422) && /model/i.test(`${code} ${message}`)) return "model";
  if (status >= 500) return "network";
  return null;
}

function kindOfCode(code: string): ModelErrorKind | null {
  if (/authentication|permission|unauthori[sz]ed|invalid_api_key/.test(code)) return "auth";
  if (/rate_limit|usage_limit|quota|insufficient/.test(code)) return "limit";
  if (/not_found|model_not/.test(code)) return "model";
  if (/overloaded|server_error|api_error|unavailable|timeout/.test(code)) return "network";
  return null;
}

// A stream's error by the status the provider's SDK gives it, as Bedrock's exceptions have: a
// throttle is a limit and an outage the network. Its other refusals say nothing more by status.
function kindOfStream(error: unknown): ModelErrorKind | null {
  if (!StreamProviderError.isInstance(error) || error.statusCode === undefined) return null;
  if (error.statusCode === 429) return "limit";
  if (error.statusCode >= 500) return "network";
  return null;
}

function headerLines(headers: Record<string, string>, provider: ProviderErrors) {
  return Object.entries(headers)
    .filter(([name]) => name === "retry-after" || provider.explains(name))
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}: ${value}`);
}

// Our error for a failure the AI SDK reports.
export function modelErrorOf(error: unknown, provider: ProviderErrors, now = new Date()): Error {
  if (RetryError.isInstance(error)) return modelErrorOf(error.lastError, provider, now);
  if (error instanceof ModelError) return error;
  if (APICallError.isInstance(error)) {
    const headers = Object.fromEntries(
      Object.entries(error.responseHeaders ?? {}).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    );
    const parsed = parseJson(error.responseBody);
    const status = error.statusCode;
    if (status === undefined) return new ModelError("network", error.message);
    const message = providerMessage(error.responseBody, parsed) ?? "(empty body)";
    const code = errorCode(parsed);
    const detail = [`${status} ${message}`, ...headerLines(headers, provider)].join("\n");
    const refused = status === 403 && POLICY_REFUSAL.test(message);
    const kind = refused
      ? null
      : tooBig(status, code, message)
        ? "context"
        : (kindOfStatus(status, message, code) ?? kindOfCode(code));
    if (!kind) return new Error(`${status} ${message}`, { cause: error });
    const resetsAt =
      kind === "limit"
        ? (provider.resetsAt?.(headers, parsed, now) ?? retryAfter(headers, now))
        : null;
    return new ModelError(kind, detail, resetsAt);
  }
  // An error event inside the stream.
  const code = errorCode(error);
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : (providerMessage(JSON.stringify(error), error) ?? "unknown");
  const kind = tooBig(undefined, code, message)
    ? "context"
    : (kindOfCode(code) ?? kindOfStream(error));
  if (kind) return new ModelError(kind, code ? `${code}: ${message}` : message);
  if (error instanceof TypeError) return new ModelError("network", message);
  return new Error(message, { cause: error });
}

export async function* streamReply(
  model: LanguageModel,
  request: ModelRequest,
  signal: AbortSignal,
  options: {
    // The system prompt, or its blocks in order.
    system?: Instructions;
    // The AI SDK's own reasoning setting, which the provider turns into its own.
    reasoning?: ModelRequest["effort"];
    providerOptions?: ProviderOptions;
    errors: ProviderErrors;
    // For a provider that takes what changed in the thread inside its conversation, how.
    changes?: InlineChanges;
    // For a provider that caches a prompt only up to where it is marked, what marks a breakpoint.
    cache?: ProviderOptions;
    // For a provider that turns tools on from the request's search tool's results, how.
    search?: ToolSearch;
    // For a provider whose prompt cache a tool choice leaves as it was: an answer-only request is
    // sent with no tool to be chosen.
    toolChoiceCached?: boolean;
    // For a provider that must be sent its reasoning back, signed, as Anthropic's thinking in a
    // tool loop, without which it quietly stops thinking and the request's cached prefix changes:
    // the key its signatures are under. Each block is given out signed as it ends, and replies'
    // blocks go back ahead of their answers.
    signedReasoning?: string;
  },
): AsyncIterable<ModelEvent> {
  const { changes, cache, signedReasoning: signed } = options;
  const offersSearch = options.search && request.tools?.some((tool) => tool.id === request.search);
  const { searched, messages } = offersSearch
    ? bySearch(request, options.search!, request.search!)
    : { searched: undefined, messages: request.messages };
  const sent = toolsSent(request, changes, searched);
  // Every tool by the name the model knows it by, sent or not: a search's result may load one.
  const ids = new Map(
    [...(request.tools ?? []), ...(request.searchable ?? [])].map((tool) => [
      toolName(tool.id),
      tool.id,
    ]),
  );
  const tools: ToolSet = Object.fromEntries(
    sent.map(({ tool, providerOptions }) => [
      toolName(tool.id),
      searched?.search.tool && tool.id === searched.toolId
        ? searched.search.tool(tool)
        : {
            description: tool.description,
            inputSchema: jsonSchema(tool.inputSchema as JSONSchema7),
            ...(providerOptions && { providerOptions }),
          },
    ]),
  );
  const result = streamText({
    model,
    ...(options.system !== undefined && {
      system: cache ? markedSystem(options.system, cache) : options.system,
    }),
    ...(options.reasoning && { reasoning: options.reasoning }),
    messages: cache
      ? marked(sdkMessages(messages, changes, searched, signed), cache)
      : sdkMessages(messages, changes, searched, signed),
    ...(changes && { allowSystemInMessages: true }),
    ...(options.providerOptions && { providerOptions: options.providerOptions }),
    // Sent in the order given.
    ...(sent.length > 0 && { tools, toolOrder: sent.map(({ tool }) => toolName(tool.id)) }),
    ...(request.answerOnly && options.toolChoiceCached && { toolChoice: "none" as const }),
    // A step with tool calls ends the request: the calls run elsewhere.
    stopWhen: [
      isStepCount(request.maxSteps),
      ({ steps }) => (steps.at(-1)?.toolCalls.length ?? 0) > 0,
    ],
    // Messages taken in at a step boundary join the conversation before the next step.
    prepareStep: async ({ stepNumber, messages }) => {
      if (stepNumber === 0 || !request.beforeStep) return undefined;
      const added = await request.beforeStep();
      return added.length > 0
        ? { messages: [...messages, ...sdkMessages(added, changes, searched, signed)] }
        : undefined;
    },
    abortSignal: signal,
    // Traced when tracing is on, with the whole prompt and reply only when content is recorded.
    telemetry: modelTelemetry(),
    // Failures arrive as stream parts and are thrown below.
    onError: () => {},
  });
  // Whether the step has reasoning yet, so that each further reasoning part starts a paragraph.
  let reasoned = false;
  let reasoningStarts = false;
  // The blocks of reasoning under way, by id, for a provider that is sent them back: their exact
  // text, and the provider's metadata as last given, as the AI SDK keeps it.
  const blocks = new Map<string, { text: string; metadata?: Record<string, unknown> }>();
  for await (const part of result.stream) {
    switch (part.type) {
      case "start-step":
        reasoned = false;
        yield { type: "step-start" };
        break;
      case "reasoning-start":
        reasoningStarts = reasoned;
        if (signed) blocks.set(part.id, { text: "", metadata: part.providerMetadata?.[signed] });
        break;
      case "reasoning-delta": {
        const block = signed ? blocks.get(part.id) : undefined;
        if (block) {
          block.text += part.text;
          block.metadata = part.providerMetadata?.[signed!] ?? block.metadata;
        }
        if (!part.text) break;
        yield { type: "reasoning", text: reasoningStarts ? `\n\n${part.text}` : part.text };
        reasoned = true;
        reasoningStarts = false;
        break;
      }
      case "reasoning-end": {
        const block = signed ? blocks.get(part.id) : undefined;
        if (!block) break;
        blocks.delete(part.id);
        const metadata = part.providerMetadata?.[signed!] ?? block.metadata;
        const { signature, redactedData } = metadata ?? {};
        if (typeof signature === "string") {
          yield { type: "reasoning-signed", text: block.text, signature };
        } else if (typeof redactedData === "string") {
          yield { type: "reasoning-signed", text: block.text, redacted: redactedData };
        }
        break;
      }
      case "text-delta":
        if (part.text) yield { type: "delta", text: part.text };
        break;
      case "file":
        yield {
          type: "file",
          mediaType: part.file.mediaType,
          data: new Uint8Array(part.file.uint8Array),
        };
        break;
      case "tool-call": {
        const toolId = ids.get(part.toolName) ?? part.toolName;
        yield {
          type: "tool-call",
          callId: part.toolCallId,
          toolId,
          input:
            searched?.search.inputOf && toolId === searched.toolId
              ? searched.search.inputOf(part.input)
              : part.input,
        };
        break;
      }
      case "finish-step":
        yield {
          type: "step-end",
          usage: providerUsage(part.usage, part.providerMetadata),
        };
        break;
      case "error":
        throw modelErrorOf(part.error, options.errors);
      case "abort":
        throw signal.reason ?? new Error("aborted");
    }
  }
}
