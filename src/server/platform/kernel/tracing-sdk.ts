// Starts tracing: the OpenTelemetry SDK, configured by the standard OTEL_* variables, exporting
// over OTLP; spans of outgoing fetches, recording only the provider headers allowed; spans of
// database queries, with their parameterised text and never their values; and the AI SDK's spans of
// each model call, with its token use, cache reads and writes, and what the provider reported, and,
// where content is recorded, the files a call was given named by kind and size, not their bytes.

import { OpenTelemetry } from "@ai-sdk/otel";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { registerTelemetry } from "ai";

import type { Tracing } from "./config.ts";
import {
  recordContent,
  recordedHeaders,
  requestHeaderPairs,
  responseHeaderPairs,
  withoutFileBytes,
} from "./tracing.ts";

// The AI SDK's spans, with what a model call is given recorded without its files' bytes.
class ModelSpans extends OpenTelemetry {
  override onStart(event: Parameters<OpenTelemetry["onStart"]>[0]) {
    super.onStart(withMessages(event));
  }

  override onLanguageModelCallStart(
    event: Parameters<OpenTelemetry["onLanguageModelCallStart"]>[0],
  ) {
    super.onLanguageModelCallStart(withMessages(event));
  }
}

function withMessages<E>(event: E): E {
  const { messages } = event as { messages?: unknown };
  return messages === undefined ? event : { ...event, messages: withoutFileBytes(messages) };
}

// The development server evaluates the entry point again after each change; tracing starts once.
const shared = globalThis as { tracingStarted?: NodeSDK };

export function startTracing(tracing: Tracing) {
  recordContent(tracing.content);
  if (shared.tracingStarted) return shared.tracingStarted;
  // The browser's spans are passed on to the collector; that request is not traced itself.
  const collector = new URL(tracing.tracesUrl).origin;
  const sdk = new NodeSDK({
    serviceName: tracing.serviceName,
    instrumentations: [
      new UndiciInstrumentation({
        // Only fetches made for traced work: replies, tool calls and requests.
        requireParentforSpans: true,
        ignoreRequestHook: (request) => request.origin === collector,
        requestHook: (span, request) => {
          span.setAttributes(recordedHeaders("request", requestHeaderPairs(request.headers)));
        },
        responseHook: (span, { response }) => {
          span.setAttributes(recordedHeaders("response", responseHeaderPairs(response.headers)));
        },
      }),
      // Only queries made for traced work: requests and runs, not periodic passes or listening.
      new PgInstrumentation({ requireParentSpan: true, enhancedDatabaseReporting: false }),
    ],
  });
  sdk.start();
  registerTelemetry(new ModelSpans({ usage: true, providerMetadata: true }));
  shared.tracingStarted = sdk;
  return sdk;
}
