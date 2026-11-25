// Lists the models a Gemini API key can chat with, from the Gemini API, and streams replies from it
// with the AI SDK's Google provider. A connection's proxy takes the place of the API for both, with
// its headers added.

import { createGoogleGenerativeAI } from "@ai-sdk/google";
import * as z from "zod";

import { described } from "@/server/models/model-data.ts";
import type { Catalog, CatalogModel } from "@/server/models/catalog.ts";
import { REPLY_IMAGES, returnedBy } from "@/server/models/attachments.ts";
import type {
  ModelFile,
  ModelGateway,
  ModelMessage,
  ModelRequest,
} from "@/server/models/gateway.ts";
import { HOSTS } from "@/shared/hosts.ts";
import { wireToolName } from "@/shared/tools.ts";

import { type ProviderErrors, streamReply } from "./ai-sdk-stream.ts";

const API_URL = HOSTS.google.baseUrl;

const modelsSchema = z.object({
  models: z
    .array(
      z.object({
        name: z.string().min(1),
        displayName: z.string().optional(),
        inputTokenLimit: z.number().int().positive().optional(),
        supportedGenerationMethods: z.array(z.string()).optional(),
        thinking: z.boolean().optional(),
      }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});

type Part = {
  text?: string;
  inlineData?: unknown;
  functionResponse?: { name?: string; parts?: unknown[] };
};
type Content = { role?: string; parts?: Part[] };

// Sends Gemini's requests with each run of contents of one role as one content, as a call's result
// followed by the images it gave back would otherwise be two turns of the user's in a row. Gemini
// takes a call's images only inside its response, so those that follow under the call's label go
// there, without the label.
export function geminiTurns(fetchFn: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (typeof init?.body !== "string") return fetchFn(input, init);
    const body = JSON.parse(init.body) as { contents?: Content[] };
    if (!Array.isArray(body.contents)) return fetchFn(input, init);
    const contents: Content[] = [];
    for (const content of body.contents) {
      const last = contents.at(-1);
      if (!last || last.role !== content.role) {
        contents.push({ ...content });
        continue;
      }
      const [label, ...images] = content.parts ?? [];
      const response =
        label?.text !== undefined &&
        images.length > 0 &&
        images.every((part) => part.inlineData) &&
        last.parts?.find(
          (part) =>
            part.functionResponse &&
            !part.functionResponse.parts &&
            label.text === returnedBy(part.functionResponse.name ?? ""),
        )?.functionResponse;
      if (response) response.parts = images;
      else last.parts = [...(last.parts ?? []), ...(content.parts ?? [])];
    }
    return fetchFn(input, { ...init, body: JSON.stringify({ ...body, contents }) });
  }) as typeof fetch;
}

// The messages with what a turn's calls gave back as one message per call under its own label,
// the reply's images after them, so that each call's images can go inside its response.
function imagesPerCall(messages: ModelMessage[]): ModelMessage[] {
  return messages.flatMap((message, at) => {
    const before = messages[at - 1];
    if (message.role !== "user" || before?.role !== "tool" || !message.files?.length) {
      return [message];
    }
    const tools = new Map(before.results.map((result) => [result.callId, result.toolId]));
    if (!message.files.some((file) => file.call && tools.has(file.call))) return [message];
    const byCall = new Map<string, ModelFile[]>();
    const reply: ModelFile[] = [];
    for (const file of message.files) {
      if (file.call && tools.has(file.call)) {
        byCall.set(file.call, [...(byCall.get(file.call) ?? []), file]);
      } else reply.push(file);
    }
    return [
      ...[...byCall].map(([call, files]) => ({
        role: "user" as const,
        text: returnedBy(wireToolName(tools.get(call)!)),
        files,
      })),
      ...(reply.length > 0 ? [{ role: "user" as const, text: REPLY_IMAGES, files: reply }] : []),
    ];
  });
}

// The request with each call's images ready to go inside its response, in what each step adds too.
export function forGemini(request: ModelRequest): ModelRequest {
  const { beforeStep } = request;
  return {
    ...request,
    messages: imagesPerCall(request.messages),
    ...(beforeStep && { beforeStep: async () => imagesPerCall(await beforeStep()) }),
  };
}

// Gemini's own models, not the embedding, image or audio ones beside them.
const CHAT = /^(gemini|gemma)-/;
const NOT_CHAT = /embedding|image|tts|audio|live|robotics|aqa/;

export function createGeminiCatalog(fetchFn: typeof fetch = fetch): Catalog {
  return {
    async list(token, signal) {
      const models: CatalogModel[] = [];
      let page: string | undefined;
      do {
        const query = new URLSearchParams({ pageSize: "1000", ...(page && { pageToken: page }) });
        const res = await fetchFn(`${token.proxy?.baseUrl ?? API_URL}/models?${query.toString()}`, {
          headers: {
            Accept: "application/json",
            "x-goog-api-key": token.access,
            ...token.proxy?.headers,
          },
          signal,
        });
        if (!res.ok) throw new Error(`model list failed with status ${res.status}`);
        const body = modelsSchema.safeParse(await res.json().catch(() => null));
        if (!body.success) throw new Error("model list response is not a list");
        for (const model of body.data.models) {
          const id = model.name.replace(/^models\//, "");
          if (!CHAT.test(id) || NOT_CHAT.test(id)) continue;
          if (!model.supportedGenerationMethods?.includes("generateContent")) continue;
          models.push(
            described("google", {
              id,
              name: model.displayName ?? id,
              ...(model.inputTokenLimit && { contextWindow: model.inputTokenLimit }),
              ...(model.thinking !== undefined && { reasoning: model.thinking }),
            }),
          );
        }
        page = body.data.nextPageToken;
      } while (page);
      return models;
    },
  };
}

// Google names requests in `x-goog-*` headers.
export const googleErrors: ProviderErrors = {
  explains: (name) => name.startsWith("x-goog-") || name.endsWith("request-id"),
};

// Replies through the Gemini API, the instructions as the system prompt. A model that can think
// does so at the effort asked for, and streams its thoughts.
export function createGeminiGateway(fetchFn: typeof fetch = fetch): ModelGateway {
  return {
    async *stream(token, request, signal) {
      // Without a key the provider falls back to one from the environment.
      if (!token.access) throw new Error("the connection has no API key");
      const provider = createGoogleGenerativeAI({
        baseURL: token.proxy?.baseUrl ?? API_URL,
        apiKey: token.access,
        headers: { ...token.proxy?.headers },
        fetch: geminiTurns(fetchFn),
      });
      yield* streamReply(provider(request.model), forGemini(request), signal, {
        system: request.instructions,
        ...(request.effort && { reasoning: request.effort }),
        errors: googleErrors,
      });
    },
  };
}
