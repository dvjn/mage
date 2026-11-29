// Lists the models a Gemini API key can chat with, from the Gemini API, and streams replies from it
// with the AI SDK's Google provider. A connection's proxy takes the place of the API for both, with
// its headers added.

import { createGoogleGenerativeAI } from "@ai-sdk/google";
import * as z from "zod";

import { described } from "@/server/capabilities/models/model-data.ts";
import type { Catalog, CatalogModel } from "@/server/capabilities/models/catalog.ts";
import { REPLY_IMAGES } from "@/server/capabilities/models/attachments.ts";
import type {
  ModelFile,
  ModelGateway,
  ModelMessage,
  ModelRequest,
} from "@/server/capabilities/models/gateway.ts";
import { HOSTS } from "@/shared/hosts.ts";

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

// Sends Gemini's requests with each run of contents of one role as one content, as a call's result
// followed by the images a reply gave back would otherwise be two turns of the user's in a row.
export function oneTurnPerRole(fetchFn: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (typeof init?.body !== "string") return fetchFn(input, init);
    const body = JSON.parse(init.body) as { contents?: { role?: string; parts?: unknown[] }[] };
    if (!Array.isArray(body.contents)) return fetchFn(input, init);
    const contents: { role?: string; parts?: unknown[] }[] = [];
    for (const content of body.contents) {
      const last = contents.at(-1);
      if (last && last.role === content.role) {
        last.parts = [...(last.parts ?? []), ...(content.parts ?? [])];
      } else contents.push({ ...content });
    }
    return fetchFn(input, { ...init, body: JSON.stringify({ ...body, contents }) });
  }) as typeof fetch;
}

// The messages with each call's images back in its result, taken from the message after the turn
// that carries them for every host, since Gemini takes a call's images only inside its function
// response, where the provider puts a result's images. A reply's images stay in a message after.
function imagesInResults(messages: ModelMessage[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const message of messages) {
    const before = out.at(-1);
    if (message.role !== "user" || before?.role !== "tool" || !message.files?.length) {
      out.push(message);
      continue;
    }
    const calls = new Set(before.results.map((result) => result.callId));
    const ofCall = (file: ModelFile) => file.call !== undefined && calls.has(file.call);
    const byCall = Map.groupBy(message.files.filter(ofCall), (file) => file.call!);
    if (byCall.size === 0) {
      out.push(message);
      continue;
    }
    out[out.length - 1] = {
      ...before,
      results: before.results.map((result) => {
        const files = byCall.get(result.callId);
        return files ? { ...result, files } : result;
      }),
    };
    const reply = message.files.filter((file) => !ofCall(file));
    if (reply.length > 0) out.push({ role: "user", text: REPLY_IMAGES, files: reply });
  }
  return out;
}

// The request with each call's images in its result, in what each step adds too.
export function forGemini(request: ModelRequest): ModelRequest {
  const { beforeStep } = request;
  return {
    ...request,
    messages: imagesInResults(request.messages),
    ...(beforeStep && { beforeStep: async () => imagesInResults(await beforeStep()) }),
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
        fetch: oneTurnPerRole(fetchFn),
      });
      yield* streamReply(provider(request.model), forGemini(request), signal, {
        system: request.instructions,
        ...(request.effort && { reasoning: request.effort }),
        errors: googleErrors,
      });
    },
  };
}
