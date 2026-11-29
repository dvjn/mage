// Compacting a thread for the agent: the earlier part of what it reads is set aside for a summary
// the thread's model writes, and the most recent part, about 20k tokens of it, is kept word for
// word; people still see the whole thread. The cut falls at a person's message with nothing before
// it still open: no run with rows on both sides of it and no call before it unsettled; for the run
// compacting while it goes on, also at one of its own later steps. The summary
// is asked for as the thread's own next request with the ask appended, so that the provider reads
// what its prompt cache holds of the thread's last turn: the same system prompt, tools, effort and
// messages, the kept part among them and named in the ask, which asks for no tool calls. When that
// request would not fit the model's context window, or the provider refuses it, or the model calls
// a tool or writes nothing, the summary is written from a prompt of its own: the conversation as
// plain labelled lines, reasoning left out and what tools gave back cut short. A later compaction
// builds on the summary before. Who wrote what is still read from the thread's rows, so a
// compaction changes nothing about whose words steered a call. A thread can also start from a
// summary of all of another's.

import { ModelError, type ModelRequest, type ModelUsage } from "@/server/models/gateway.ts";
import type { OpenModel } from "@/server/models/service.ts";
import { addUsage } from "@/shared/usage.ts";
import type { Actor, NewEvent } from "@/server/journal/thread/index.ts";
import { valueForAgent } from "@/shared/mcp.ts";
import { wireToolName } from "@/shared/tools.ts";
import {
  asksToCompact,
  type CompactionRow,
  type HumanRow,
  type ToolRow,
  type TranscriptRow,
} from "@/shared/transcript.ts";

import { movedOutput, noticeLine } from "./context.ts";
import { personLabel } from "@/shared/people.ts";

// The tool the agent compacts the thread with.
export const COMPACT_TOOL = "thread.compact";

// About how many tokens of the most recent conversation are kept word for word.
export const KEEP_TOKENS = 20_000;

// The most characters of what a tool gave back the summary is written from.
export const RESULT_CHARS = 2_000;

// The most of the model's context window the thread's own request may take to ask for the summary
// with; the rest allows for the estimate's error and the summary.
export const FITS_SHARE = 0.8;

// About how many tokens the text is, at four characters to a token.
export function tokensOf(text: string) {
  return Math.ceil(text.length / 4);
}

function json(value: unknown) {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

// What a tool call gave back, as the agent reads it.
function resultOf(row: ToolRow) {
  const moved = movedOutput(row);
  if (moved) return json(moved.value);
  if (row.output) {
    return row.output.ok ? json(valueForAgent(row.output.value)) : `Error: ${row.output.error}`;
  }
  if (row.state === "skipped") return "Skipped.";
  if (row.state === "waiting" || row.state === "ready") return null;
  return "Not run.";
}

// Whether the agent reads the reply: one finished, and not tried again.
function readReply(row: TranscriptRow) {
  return row.kind === "agent" && row.status !== "streaming" && !row.retried;
}

// About how many tokens of the row the agent reads.
function rowTokens(row: TranscriptRow) {
  switch (row.kind) {
    case "human":
      return asksToCompact(row) ? 0 : tokensOf(row.command?.text ?? row.text);
    case "agent":
      return readReply(row) ? tokensOf(row.text) : 0;
    case "tool":
      return row.within
        ? 0
        : tokensOf(json(row.asked ?? row.input)) + tokensOf(resultOf(row) ?? "");
    case "notice":
      return tokensOf(row.text);
    default:
      return 0;
  }
}

// The thread's latest compaction, if any.
export function latestCompaction(rows: readonly TranscriptRow[]) {
  return rows.findLast((row): row is CompactionRow => row.kind === "compaction") ?? null;
}

// The index of the first row the agent reads word for word: the one its latest compaction kept
// from, or the first.
export function keptFrom(rows: readonly TranscriptRow[]) {
  const compaction = latestCompaction(rows);
  if (!compaction) return 0;
  const index = rows.findIndex((row) => row.seq >= compaction.firstKeptSeq);
  return index === -1 ? rows.length : index;
}

// The rows with those the agent reads word for word made whole by `whole`, which reads the results
// kept apart from the log back into the rows it is given; those before the latest compaction's cut
// are left as they are.
export async function wholeWhereRead<Row extends TranscriptRow>(
  rows: readonly Row[],
  whole: (rows: readonly Row[]) => Promise<readonly Row[]>,
): Promise<readonly Row[]> {
  const from = keptFrom(rows);
  return from === 0
    ? await whole(rows)
    : [...rows.slice(0, from), ...(await whole(rows.slice(from)))];
}

// What the agent reads of the thread: the summary of its latest compaction, if any, and the rows
// after that compaction's cut, compactions and requests for them left out.
export function readOf(rows: readonly TranscriptRow[]) {
  const compaction = latestCompaction(rows);
  const read = rows
    .slice(keptFrom(rows))
    .filter((row) => row.kind !== "compaction" && !(row.kind === "human" && asksToCompact(row)));
  return { summary: compaction?.summary ?? null, rows: read };
}

// Whether the agent reads the row as part of the conversation.
function inConversation(row: TranscriptRow) {
  if (row.kind === "human") return !asksToCompact(row);
  return (row.kind === "tool" && !row.within) || row.kind === "notice" || readReply(row);
}

// Whether the agent reads anything word for word that a compaction could summarise.
export function anythingToCompact(rows: readonly TranscriptRow[]) {
  return rows.slice(keptFrom(rows)).some(inConversation);
}

// The run a row belongs to; a job runs beside the run that asked for it, in none.
function runOf(row: TranscriptRow) {
  if (row.kind === "tool" && row.background && !row.moved) return null;
  return "runId" in row ? row.runId : null;
}

// Where the thread would be cut: the index of the first row kept, after some of the conversation
// since the latest compaction's cut, with nothing before it still open. That is at a person's
// message no run is under way across; and, for the run `within` compacting while it goes on, also
// at the start of any of its steps after its first and at a person's message steering it, once
// every call before settled. The earliest such place that keeps no more than `keep` tokens, else
// the latest; null when there is none, and so nothing to summarise.
export function cutOf(
  rows: readonly TranscriptRow[],
  keep = KEEP_TOKENS,
  within?: string,
): number | null {
  const start = keptFrom(rows);
  // Where each run's rows begin and end, and so the places a run other than `within` is under way
  // across.
  const spans = new Map<string, [number, number]>();
  rows.forEach((row, index) => {
    const runId = runOf(row);
    if (!runId || runId === within) return;
    const span = spans.get(runId);
    spans.set(runId, [span?.[0] ?? index, index]);
  });
  const across = Array.from({ length: rows.length + 1 }, () => 0);
  for (const [first, last] of spans.values()) {
    across[first + 1]! += 1;
    across[last + 1]! -= 1;
  }
  const kept = Array.from({ length: rows.length + 1 }, () => 0);
  for (let index = rows.length - 1; index >= 0; index--) {
    kept[index] = kept[index + 1]! + rowTokens(rows[index]!);
  }
  const places: number[] = [];
  let running = across[0]!;
  let unsettled = false;
  let content = false;
  // Whether a step of the run `within` came before, so that one starting here is not its first.
  let stepped = false;
  const ownStep = (row: TranscriptRow) =>
    row.kind === "agent" && !!within && row.runId === within && readReply(row);
  for (let index = 1; index < rows.length; index++) {
    running += across[index]!;
    const before = rows[index - 1]!;
    if (before.kind === "tool" && resultOf(before) === null) unsettled = true;
    if (index - 1 >= start && inConversation(before)) content = true;
    if (ownStep(before)) stepped = true;
    const row = rows[index]!;
    const step = stepped && ownStep(row);
    if (!content || !(row.kind === "human" || step) || before.seq === row.seq) continue;
    if (running === 0 && !unsettled) places.push(index);
  }
  return places.find((index) => kept[index]! <= keep) ?? places.at(-1) ?? null;
}

// The conversation as the summary is written from it: each person's words, the agent's replies, its
// calls and what they gave back, as plain labelled lines; each tool by the name the model calls it,
// where `toolName` says.
export function conversationText(
  rows: readonly TranscriptRow[],
  toolName?: (toolId: string) => string,
) {
  const named = (id: string) => (toolName ? wireToolName(toolName(id)) : id);
  const lines: string[] = [];
  for (const row of rows) {
    if (row.kind === "human") {
      if (!asksToCompact(row)) {
        lines.push(`[${personLabel(row.author)}]: ${row.command?.text ?? row.text}`);
        // The summary knows an image was there, not what it showed.
        for (const file of row.files ?? []) lines.push(`[image: ${file.name ?? "Image"}]`);
      }
    } else if (row.kind === "notice") {
      lines.push(noticeLine(row));
    } else if (row.kind === "agent") {
      if (readReply(row)) {
        if (row.text) lines.push(`[Agent]: ${row.text}`);
        for (const file of row.files ?? []) lines.push(`[image: ${file.name ?? "Image"}]`);
      }
    } else if (row.kind === "tool" && !row.within) {
      lines.push(`[Agent called tool]: ${named(row.toolId)} ${json(row.asked ?? row.input)}`);
      const result = resultOf(row);
      if (result !== null) {
        const cut = result.length > RESULT_CHARS;
        lines.push(
          `[Tool result]: ${cut ? `${result.slice(0, RESULT_CHARS)} (cut short)` : result}`,
        );
      }
    }
  }
  return lines.join("\n");
}

export const SUMMARY_INSTRUCTIONS = [
  "You write the summary a conversation continues from once its earlier part is set aside. Several people talk with an AI agent in a shared thread; the agent reads your summary in place of the part it covers, then the rest of the conversation word for word.",
  "Write it in Markdown under these headings: Goal, Who asked for what, Decisions, Progress, Open questions, Key details.",
  "Name people as the conversation does. Keep exact names, numbers, paths and identifiers. Leave out what no longer matters. Write the summary alone, with nothing before or after it.",
].join("\n");

// What the summary is written from: the summary before, if any, the rows it covers, and the focus
// asked for; where the oldest of those rows were left out to fit the model, a line saying so;
// where part of the conversation is kept, a line saying where it starts; and, where the cut falls
// inside the agent's run, a line asking for its task to carry on.
export function summaryRequest(
  previous: string | null,
  rows: readonly TranscriptRow[],
  focus = "",
  toolName?: (toolId: string) => string,
  cut = false,
  { kept = null, inRun = false }: { kept?: Kept | null; inRun?: boolean } = {},
) {
  return [
    ...(previous ? [`The summary so far:\n${previous}`] : []),
    ...(cut ? [LEFT_OUT] : []),
    `${previous ? "The conversation since" : "The conversation"}:\n${conversationText(rows, toolName)}`,
    ...(kept ? [keptLine(kept, "the agent")] : []),
    ...(inRun ? [midTask("the agent")] : []),
    ...(focus ? [`Keep in particular: ${focus}`] : []),
  ].join("\n\n");
}

// Said where the oldest rows were left out of what the summary is written from.
export const LEFT_OUT = "The earliest messages were left out to fit the model; this starts later.";

// The request for a summary of the rows written on its own, from the summary before and as many of
// the newest rows as fit the model's context window; all of them, where the window is not known.
// `from` is the first row it may cover; the request and the first row it does cover.
export function plainSummary(input: {
  threadId: string;
  previous: string | null;
  rows: readonly TranscriptRow[];
  from?: number;
  focus: string;
  toolName?: (toolId: string) => string;
  contextWindow?: number;
  kept?: Kept | null;
  inRun?: boolean;
}): { request: Omit<ModelRequest, "model">; from: number } {
  const { previous, rows, focus, toolName, contextWindow, kept = null, inRun = false } = input;
  const ask = (from: number): Omit<ModelRequest, "model"> => ({
    instructions: SUMMARY_INSTRUCTIONS,
    messages: [
      {
        role: "user",
        text: summaryRequest(previous, rows.slice(from), focus, toolName, from > 0, {
          kept,
          inRun,
        }),
      },
    ],
    maxSteps: 1,
    sessionId: `${input.threadId}:compact`,
  });
  let from = input.from ?? 0;
  // The oldest rows go an eighth at a time, keeping at least the newest.
  while (from < rows.length - 1 && !fits(ask(from), contextWindow)) {
    from += Math.max(1, Math.ceil((rows.length - from) / 8));
  }
  from = Math.min(from, Math.max(0, rows.length - 1));
  return { request: ask(from), from };
}

// How many times the summary written on its own is asked for again, with less, when the model
// refuses it as too long: the window is known only roughly, and not at all for some models.
const SHORTER_TRIES = 3;

// What the thread's next model call would send: its system prompt, messages, effort and tools,
// with the name the model calls each tool by, from its id, for text written from the thread.
export type ThreadRequest = Omit<ModelRequest, "model" | "maxSteps" | "beforeStep"> & {
  toolName?: (toolId: string) => string;
};

// The thread's request as the model is sent it.
export function modelPart({ toolName: _toolName, ...request }: ThreadRequest) {
  return request;
}

// Said where the cut falls inside the agent's run, so the summary carries its task on: to the agent
// when it writes the summary itself, or about it when the summary is written on its own.
export function midTask(to: "you" | "the agent") {
  const [who, has, was, can] =
    to === "you"
      ? ["You are", "you have", "you were", "you can"]
      : ["The agent is", "it has", "it was", "it can"];
  return `${who} in the middle of a task: say what was asked, what ${has} done so far and found, and what ${was} about to do next, so ${can} carry on from the summary.`;
}

// The agent's own step a cut inside its run keeps from: what it wrote and the tools it called.
export interface KeptStep {
  text: string;
  tools: string[];
}

// Where the kept part starts: the person's message, or the agent's own step.
export type Kept = Pick<HumanRow, "author" | "text" | "command"> | KeptStep;

// Where the kept part of a cut at `at` starts, as the summary names it; null when nothing is kept.
export function keptAt(
  rows: readonly TranscriptRow[],
  at: number,
  toolName?: (toolId: string) => string,
): Kept | null {
  const first = rows[at];
  if (first?.kind === "agent") {
    const named = (id: string) => (toolName ? wireToolName(toolName(id)) : id);
    const calls = rows.filter(
      (row): row is ToolRow => row.kind === "tool" && row.messageId === first.id && !row.within,
    );
    return { text: first.text, tools: [...new Set(calls.map((row) => named(row.toolId)))] };
  }
  return (
    rows.slice(at).find((row): row is HumanRow => row.kind === "human" && !asksToCompact(row)) ??
    null
  );
}

// The line naming where the kept part starts, to the agent when it writes the summary itself, or
// about it when the summary is written on its own.
export function keptLine(kept: Kept, to: "you" | "the agent") {
  // The start quoted on one line, so it reads as a quote and not as lines of the prompt.
  const excerpt = (text: string) => {
    const words = text.replace(/\s+/g, " ").trim();
    return words.length > 200 ? `${words.slice(0, 200)}…` : words;
  };
  const whose = to === "you" ? "your" : "the agent's";
  const what =
    "author" in kept
      ? `the message of ${personLabel(kept.author)} that starts "${excerpt(kept.command?.text ?? kept.text)}"`
      : kept.text
        ? `${whose} reply that starts "${excerpt(kept.text)}"`
        : kept.tools.length > 0
          ? `${whose} step that called ${kept.tools.join(", ")}`
          : `${whose} step that follows`;
  return `Summarise the conversation before ${what}. That and all after it are kept word for word: leave them out.`;
}

// The ask appended to the thread's own request: what to summarise, up to where the kept part
// starts, if anywhere, and how; and, with the cut inside the agent's run, to carry its task on.
export function summaryAsk(input: {
  previous: boolean;
  kept: Kept | null;
  focus?: string;
  inRun?: boolean;
}) {
  const { previous, kept, focus = "", inRun = false } = input;
  return [
    "Write the summary this conversation continues from once its earlier part is set aside: from your next turn you read it in place of the part it covers, then the rest word for word.",
    kept ? keptLine(kept, "you") : "Summarise the whole conversation.",
    ...(inRun ? [midTask("you")] : []),
    ...(previous
      ? [
          "The conversation starts with the summary of an earlier part. Yours takes its place: carry over what still matters from it.",
        ]
      : []),
    "Write it in Markdown under these headings: Goal, Who asked for what, Decisions, Progress, Open questions, Key details.",
    "Name people as the conversation does. Keep exact names, numbers, paths and identifiers. Leave out your reasoning, and keep only what matters of what tools gave back. Leave out what no longer matters.",
    ...(focus ? [`Keep in particular: ${focus}`] : []),
    "Call no tools. Reply with the summary alone, with nothing before or after it.",
  ].join("\n");
}

// The thread's own request with the ask for the summary appended, for one model step. The ask
// names where the kept part starts.
export function compactionRequest(
  thread: ThreadRequest,
  rows: readonly TranscriptRow[],
  at: number,
  focus = "",
  inRun = false,
): Omit<ModelRequest, "model"> {
  const ask = summaryAsk({
    previous: latestCompaction(rows) !== null,
    kept: keptAt(rows, at, thread.toolName),
    focus,
    inRun,
  });
  return {
    ...modelPart(thread),
    messages: [...thread.messages, { role: "user", text: ask }],
    maxSteps: 1,
    answerOnly: true,
  };
}

// Whether the request takes no more than its share of the model's context window, by its size;
// one to a model whose window is not known is sent, and the provider says if it does not fit.
export function fits(request: Omit<ModelRequest, "model">, contextWindow?: number) {
  if (!contextWindow) return true;
  return requestTokens(request) <= contextWindow * FITS_SHARE;
}

// About how many tokens the request takes: its system prompt, messages and tools.
function requestTokens(
  request: Pick<ModelRequest, "instructions" | "messages" | "tools" | "searchable">,
) {
  const { instructions, messages, tools, searchable } = request;
  return tokensOf(instructions) + tokensOf(JSON.stringify([messages, tools, searchable]));
}

// How many tokens the context takes before a compaction and after it. Before is what the context
// indicator shows, last measured by the provider, unless the thread's request is thought larger
// since; the request counts the system prompt and tools as well as the rows. After takes out what
// the summary replaces, scaled from the request's rough count to that measure; without the request
// the measure also holds what the rows leave out, so nothing is scaled.
export function compactedTokens(input: {
  rows: readonly TranscriptRow[];
  at: number;
  summary: string;
  request?: ThreadRequest;
  used?: number;
}) {
  const { rows, at, summary, request, used = 0 } = input;
  const from = keptFrom(rows);
  const previous = latestCompaction(rows)?.summary;
  const tokens = (start: number, end = rows.length) =>
    rows.slice(start, end).reduce((sum, row) => sum + rowTokens(row), 0);
  const replaced = (previous ? tokensOf(previous) : 0) + tokens(from, at);
  const estimate = request ? requestTokens(request) : replaced + tokens(at);
  const before = Math.max(used, estimate);
  const scale = request && estimate > 0 ? before / estimate : 1;
  const after = Math.round(before - (replaced - tokensOf(summary)) * scale);
  return { tokensBefore: before, tokensAfter: Math.max(tokensOf(summary), after) };
}

// A failure the provider refused the request for, as one too long is, rather than the sign-in, a
// limit or the network.
function refused(err: unknown) {
  return !(err instanceof ModelError) || err.kind === "model" || err.kind === "context";
}

function tooLong(err: unknown) {
  return err instanceof ModelError && err.kind === "context";
}

// The summary the model writes for the request, adding the tokens it used to `usage`; null when it
// called a tool or wrote nothing.
async function summaryFrom(
  model: OpenModel,
  request: Omit<ModelRequest, "model">,
  usage: ModelUsage,
  signal: AbortSignal,
) {
  let text = "";
  let called = false;
  for await (const event of model.stream(request, signal)) {
    if (event.type === "delta") text += event.text;
    if (event.type === "tool-call") called = true;
    if (event.type === "step-end") {
      addUsage(usage, event.usage);
    }
  }
  const summary = text.trim();
  return called || !summary ? null : summary;
}

export interface Compacted {
  summary: string;
  firstKeptSeq: number;
  // How many rows the summary covers for the first time.
  summarised: number;
  tokensBefore: number;
  tokensAfter: number;
}

// The summary the model writes of the conversation before the row at `at`, all of it when that is
// past the last, with the tokens it took. Given the thread's own request, it asks with that first.
// Given the run compacting while it goes on, a cut after its start asks for its task to carry on.
async function summaryUpTo(input: {
  threadId: string;
  rows: readonly TranscriptRow[];
  at: number;
  model: OpenModel;
  request?: ThreadRequest;
  focus?: string;
  within?: string;
  signal: AbortSignal;
}) {
  const { threadId, rows, at, model, focus = "", within, signal } = input;
  const previous = latestCompaction(rows)?.summary ?? null;
  const usage: ModelUsage = { inputTokens: 0, outputTokens: 0 };
  const inRun =
    !!within && rows.slice(0, at).some((row) => row.kind === "agent" && row.runId === within);
  let summary: string | null = null;
  const own = input.request && compactionRequest(input.request, rows, at, focus, inRun);
  if (own && fits(own, model.contextWindow)) {
    try {
      summary = await summaryFrom(model, own, usage, signal);
    } catch (err) {
      if (signal.aborted || !refused(err)) throw err;
    }
  }
  if (summary === null) {
    const covered = rows.slice(keptFrom(rows), at);
    let from = 0;
    for (let tries = 0; ; tries += 1) {
      const plain = plainSummary({
        threadId,
        previous,
        rows: covered,
        from,
        focus,
        kept: keptAt(rows, at, input.request?.toolName),
        inRun,
        ...(input.request?.toolName && { toolName: input.request.toolName }),
        ...(model.contextWindow && { contextWindow: model.contextWindow }),
      });
      try {
        summary = await summaryFrom(model, plain.request, usage, signal);
        break;
      } catch (err) {
        // Still too long: again with the older half of what it covered left out, keeping the
        // newest row and the summary before.
        const last = plain.from >= covered.length - 1;
        if (signal.aborted || !tooLong(err) || tries >= SHORTER_TRIES || last) throw err;
        from = plain.from + Math.ceil((covered.length - plain.from) / 2);
      }
    }
  }
  if (!summary) throw new Error("The model wrote no summary.");
  return { summary, usage };
}

// A summary of the whole conversation the agent reads, for a thread to start from, with about
// how many tokens it read before and the tokens the summary took.
export async function summarise(input: {
  threadId: string;
  rows: readonly TranscriptRow[];
  model: OpenModel;
  request?: ThreadRequest;
  signal: AbortSignal;
}) {
  const { rows, request } = input;
  const written = await summaryUpTo({ ...input, at: rows.length });
  const at = rows.length;
  const { tokensBefore } = compactedTokens({ rows, at, summary: written.summary, request });
  return { ...written, tokensBefore };
}

// Compacts the thread with the model: writes the summary and appends the compaction. Null, with
// nothing written, when there is nothing to summarise. Given the thread's own request, it asks with
// that first. Given the run compacting while it goes on, the cut may fall inside it.
export async function compact(input: {
  threadId: string;
  rows: readonly TranscriptRow[];
  model: OpenModel;
  request?: ThreadRequest;
  focus?: string;
  within?: string;
  // The tokens the context took as the context indicator shows them, where known.
  used?: number;
  actor: Actor;
  write: <T>(work: (append: (event: NewEvent) => Promise<unknown>) => Promise<T>) => Promise<T>;
  signal: AbortSignal;
}): Promise<Compacted | null> {
  const { rows, focus = "", actor, write } = input;
  const at = cutOf(rows, KEEP_TOKENS, input.within);
  if (at === null) return null;
  const { summary, usage } = await summaryUpTo({ ...input, at });
  const done: Compacted = {
    summary,
    firstKeptSeq: rows[at]!.seq,
    summarised: at - keptFrom(rows),
    ...compactedTokens({ rows, at, summary, request: input.request, used: input.used }),
  };
  const used = usage.inputTokens + usage.outputTokens > 0 || usage.cost !== undefined;
  await write(async (append) =>
    append({
      type: "thread.compacted",
      actor,
      data: {
        summary,
        firstKeptSeq: done.firstKeptSeq,
        ...(focus && { focus }),
        tokensBefore: done.tokensBefore,
        tokensAfter: done.tokensAfter,
        ...(used && { usage }),
      },
    }),
  );
  return done;
}
