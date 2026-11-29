// The steps every tool call takes once judged, whoever makes it, a run, a job or a script: run in a
// span of its own, and its result recorded as one event.

import { type Span, SpanStatusCode } from "@opentelemetry/api";

import type { Files } from "@/server/capabilities/files/index.ts";
import { contentRecorded, tracer } from "@/server/platform/kernel/tracing.ts";
import type { ToolOutput } from "@/server/capabilities/tools/index.ts";
import type { FilePart } from "@/shared/files.ts";
import type { EventDataMap } from "@/shared/threads/events.ts";

// The span a call runs in.
export function toolSpan(toolId: string, callId: string, input: unknown) {
  return tracer.startSpan(`execute_tool ${toolId}`, {
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": toolId,
      "gen_ai.tool.call.id": callId,
      ...(contentRecorded() && { "gen_ai.tool.call.arguments": JSON.stringify(input) }),
    },
  });
}

// Ends the call's span with what it gave back.
export function spanEnded(span: Span, output: ToolOutput) {
  span.setAttribute("tool.outcome", output.ok ? "ok" : "error");
  if (!output.ok) span.setStatus({ code: SpanStatusCode.ERROR });
  if (contentRecorded()) {
    const result = JSON.stringify(output.ok ? output.value : output.error);
    if (result) span.setAttribute("gen_ai.tool.call.result", result);
  }
  span.end();
}

// What a tool throws once it paused its call to wait for something, as a script does at a call
// waiting for a person: its call stays open, and the run waits as for any approval.
export class CallPaused extends Error {
  constructor() {
    super("paused");
  }
}

// What the call gave back, ready to record: the files it gave back kept as files, before the write
// that records it, and the output without their bytes. Without files to keep them in, they are
// dropped and the value, which names them, stays.
export async function keptOutput(
  files: Pick<Files, "keep"> | undefined,
  output: ToolOutput,
): Promise<{ output: ToolOutput; files: FilePart[] }> {
  if (!output.ok || !output.files) return { output, files: [] };
  const { files: given, ...rest } = output;
  return { output: rest, files: files && given.length > 0 ? await files.keep(given) : [] };
}

// Has the thread hold the files a result names, in the write that records it.
export async function linkRan(
  files: Pick<Files, "link"> | undefined,
  threadId: string,
  data: EventDataMap["tool.ran"],
) {
  if (files && data.files?.length) {
    await files.link(
      threadId,
      data.files.map((file) => file.fileId),
    );
  }
}

// What the call's result event says: what it gave back or why it failed, the files it gave back,
// how long it ran, whose login it ran with and the standing approval it ran on.
export function ranData(
  runId: string,
  callId: string,
  output: ToolOutput,
  ms: number,
  extra: { standingOn?: string; files?: FilePart[] } = {},
): EventDataMap["tool.ran"] {
  const { files, ...rest } = extra;
  return {
    runId,
    callId,
    ms,
    ...(output.ok ? { ok: true, value: output.value } : { ok: false, error: output.error }),
    ...(output.ranAs && { ranAs: output.ranAs }),
    ...(files?.length && { files }),
    ...rest,
  };
}
