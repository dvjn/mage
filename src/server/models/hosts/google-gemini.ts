// Lists the models a Gemini API key can chat with, from the Gemini API, and streams replies from it
// with the AI SDK's Google provider. A connection's proxy takes the place of the API for both, with
// its headers added.

import { createGoogleGenerativeAI } from "@ai-sdk/google";
import * as z from "zod";

import { described } from "@/server/models/model-data.ts";
import type { Catalog, CatalogModel } from "@/server/models/catalog.ts";
import type { ModelGateway } from "@/server/models/gateway.ts";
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
// followed by the images it gave back would otherwise be two turns of the user's in a row.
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
      yield* streamReply(provider(request.model), request, signal, {
        system: request.instructions,
        ...(request.effort && { reasoning: request.effort }),
        errors: googleErrors,
      });
    },
  };
}
