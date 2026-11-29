// The agent worker: an in-process loop, woken by the event signals and by a slow poll, that claims
// queued runs and drives each one. A run takes in every message waiting for it before its first
// model call, then streams the model's reply, one reserved slot per model step, storing every piece
// as it comes; at each step boundary it takes in the messages sent to steer it, and a steer that
// arrives during its last step earns it one more step. Queued messages wait for the run after it.
// A stop request aborts the stream and ends the run with its partial reply kept. Every write a run
// makes checks its lease in the same transaction, and a renewal keeps the lease while the run
// works. Runs left running by a stopped server are failed with their partial reply rebuilt from its
// stored pieces, and tried again until the same input has failed too many times. A run that fails
// says why in a way people can act on: the provider's failure kind, what it said and, for a limit,
// when it resets. A step that calls tools ends the model call; each call is recorded and decided
// before any result goes back: it runs at once, or the run waits for a person's decision, or for an
// answer to a call that asks questions, letting its lease go and keeping nothing in memory. A
// decision or an answer queues the run again, and the worker that claims it reads the thread's log
// to see where its calls stand, checks each approval and answer still holds, runs what it may and
// goes on; a restart takes the same path. MCP tools stay out of the model's requests until it
// searches for them, and those it turns on stay on in the thread. A message asking to compact the
// thread waits for the run before it to end, and gets a run of its own that writes the summary and
// replies with nothing; other runs leave it waiting. Notices wait like a steer: each
// boundary takes all of them in together, and those left when a run ends start the next. What a
// thread offers and tells the agent, and what it reads ahead of the thread, can depend on the
// thread, as a subagent's do; and whoever needs to hears of each run that ends. Each run is traced
// as a root span of its own, linked to whatever woke its thread, with a span for each tool call.

import type { SQL } from "drizzle-orm";
import {
  context,
  INVALID_SPAN_CONTEXT,
  ROOT_CONTEXT,
  type Span,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { addUsage } from "@/shared/usage.ts";
import type { FilePart } from "@/shared/files.ts";
import { START_SUBAGENT } from "@/shared/subagents.ts";
import { ulid } from "ulid";

import type { AfterCommit, Sync, Transact } from "@/server/platform/sync/sync.ts";
import { type Lease as RowLease, LeaseLost } from "@/server/platform/sync/lease.ts";
import type { Signals } from "@/server/platform/sync/signals.ts";
import {
  connectionOf,
  failureSentence,
  latestCompaction,
  type Transcripts,
  wholeWhereRead,
} from "@/server/journal/transcripts/index.ts";
import type { Files } from "@/server/capabilities/files/index.ts";
import type { Logger } from "@/server/platform/kernel/logger.ts";
import type { RunTraces } from "@/server/platform/kernel/tracing.ts";
import {
  type Effort,
  ModelError,
  type ModelMessage,
  modelPart,
  type ModelToolCall,
  type ModelUsage,
  type ThreadRequest,
  type Models,
  type OpenModel,
} from "@/server/capabilities/models/index.ts";
import type { AgentScope, ThreadAccess } from "@/server/policy/access/index.ts";
import type { Space, SpaceStore } from "@/server/tenancy/spaces/index.ts";
import type { Append, ThreadLog } from "@/server/journal/log/index.ts";
import type { DeltaStore, Thread, ThreadStore } from "@/server/journal/thread/index.ts";
import type { Queue } from "@/server/admission/queue/index.ts";
import type { EventDataMap, ReplyPart, ReplyStatus, RunReason } from "@/shared/threads/events.ts";
import {
  asksToCompact,
  type SignedReasoning,
  type Transcript,
  type TranscriptRow,
} from "@/shared/transcript.ts";

import type { CallContext, Calls, RequestContext, RunHold } from "@/server/runtime/calls/calls.ts";
import type { Notice } from "@/server/journal/notices/index.ts";

import { type AgentView, type AgentViews, namesOf } from "./agent-view.ts";
import { compact, COMPACT_TOOL } from "./compaction.ts";
import { hintKey, hintNotice, thresholdKey, thresholdNotice } from "./context-advisor.ts";
import {
  contextOf,
  type Guidance,
  type ToolOn,
  humanMessage,
  instructionsFor,
  NO_GUIDANCE,
  noticesMessage,
} from "@/server/capabilities/agent/index.ts";
import {
  deferredByServer,
  foundIn,
  type AnyToolSpec,
  type DeferredTool,
  type ModelNames,
  type ProducedFile,
  type SpaceTools,
  type ToolNames,
  type Tools,
  type AgentCapabilities,
  type AgentTools,
  agentCapabilities,
} from "@/server/capabilities/tools/index.ts";

export type RunStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled";

export type EndStatus = Extract<RunStatus, "completed" | "failed" | "cancelled">;

export interface Run {
  id: string;
  threadId: string;
  // The branch it writes in.
  branchId: string;
  status: RunStatus;
  // The seq of the message that woke the agent.
  wokenBySeq: number;
  // The model ref it replied with, once it started.
  model: string | null;
  // The model and effort it was asked to reply with in place of the thread's, if any.
  askedModel: string | null;
  askedEffort: Effort | null;
  // The run this one follows, and why.
  continuesRunId: string | null;
  reason: RunReason | null;
  // Who woke the agent; null for a retry or once that user is gone.
  createdBy: string | null;
  // How many times this input has been tried, counting this run.
  attempt: number;
  cancelRequestedAt: Date | null;
  cancelRequestedBy: string | null;
  // Stopped with the run that started its thread, whose agent is not told.
  cancelSilent: boolean;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  leaseEpoch: number;
  inputTokens: number;
  outputTokens: number;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
}

export interface NewRun {
  threadId: string;
  // The thread's current branch when not given.
  branchId?: string;
  askedModel?: string | null;
  askedEffort?: Effort | null;
  wokenBySeq: number;
  createdBy: string | null;
  continuesRunId?: string | null;
  reason?: RunReason | null;
  attempt?: number;
}

// Where runs are stopped: the current branch of a thread, a branch, or every thread of a space or
// of an org.
export type StopTarget =
  | { threadId: string }
  | { branchId: string }
  | { spaceId: string }
  | { orgId: string };

// The right to write for a run, held by one worker until it ends or expires.
export interface Lease extends RowLease {
  runId: string;
}

export { LeaseLost };

export interface RunStore {
  create(run: NewRun): Promise<Run>;
  find(id: string): Promise<Run | null>;
  // The newest run of the thread's current branch.
  latest(threadId: string): Promise<Run | null>;
  // The queued, running or waiting run of the thread's current branch.
  active(threadId: string): Promise<Run | null>;
  // The same, and the newest, of each thread's current branch, for the threads named.
  activeOnCurrent(threadIds: string[]): Promise<Run[]>;
  latestIn(threadIds: string[]): Promise<Run[]>;
  // The branch's queued, running or waiting run.
  activeOn(branchId: string): Promise<Run | null>;
  // The threads with a queued, running or waiting run.
  activeThreadIds(): Promise<string[]>;
  // The queued, running and waiting runs of the space's threads, or of the threads named.
  activeInSpace(spaceId: string): Promise<Run[]>;
  activeIn(threadIds: string[]): Promise<Run[]>;
  // Threads whose agent has an input to start on and no run under way.
  stranded(): Promise<string[]>;
  // Asks each run under way there that nobody asked yet to stop, in one statement each, queueing
  // again one that waits so that a worker ends it; the runs asked. A null user is the server
  // itself, as when the agent may no longer run in the thread's space.
  stop(target: StopTarget, by: string | null, silent: boolean, at: Date): Promise<Run[]>;
  // Takes the oldest queued run for the owner, for `leaseMs`.
  claim(owner: string, leaseMs: number): Promise<Run | null>;
  // Takes a running run whose lease ran out, for `leaseMs`.
  takeOver(id: string, owner: string, leaseMs: number): Promise<Run | null>;
  // Running runs whose lease ran out.
  stale(): Promise<Run[]>;
  // Ends the lease now, so that whoever looks next takes the run over.
  expire(lease: Lease): Promise<void>;
  // The run as it is now; throws LeaseLost unless the lease holds. With `withThread`, it also
  // locks the run's thread as a write to it does, in the same statement, which selects `notify`
  // too.
  hold(lease: Lease, withThread?: boolean, notify?: SQL): Promise<Run>;
  // Extends the lease; throws LeaseLost unless it holds.
  renew(lease: Lease, leaseMs: number): Promise<Run>;
  // Records the model the run replies with.
  setModel(lease: Lease, model: string): Promise<void>;
  // Lets the lease go while the run waits for a person's decision; nothing holds it meanwhile.
  // Null once someone asked it to stop, for its holder to end it.
  wait(lease: Lease): Promise<Run | null>;
  // Queues a waiting run again, to be claimed like any other; false when it was not waiting.
  resume(runId: string): Promise<boolean>;
  // Ends the run and lets its lease go. Why a run failed is told by its run.failed event.
  end(
    lease: Lease,
    outcome: { status: EndStatus; usage?: { inputTokens: number; outputTokens: number } },
  ): Promise<Run>;
}

export interface RunWorkerOptions {
  runs: RunStore;
  // Records the run's tool calls, decides which may run, and runs them.
  calls: Pick<Calls, "request" | "next" | "run" | "closeFor">;
  // Where the inputs waiting for the agent stand, and how a run takes them in.
  queue: Pick<Queue, "waiting" | "admission" | "enqueue">;
  // Where the tools and instructions threads' agents read are kept.
  views: Pick<AgentViews, "put" | "get">;
  threads: Pick<ThreadStore, "find" | "eventAt">;
  // Held while a run executes, so its thread is folded once.
  transcripts: Pick<Transcripts, "of" | "hold" | "whole">;
  spaceStore: Pick<SpaceStore, "find">;
  deltas: DeltaStore;
  log: ThreadLog;
  signals: Signals;
  transact: Transact;
  afterCommit: AfterCommit;
  // Names this server instance in the leases it takes on runs.
  instanceId: string;
  // The worker's periodic pass and the keeper of its leases.
  sync: Pick<Sync, "ticker" | "keeper" | "inTransaction" | "holds">;
  models: Pick<Models, "open" | "pickReply">;
  tools: Pick<
    Tools,
    | "toolsIn"
    | "offered"
    | "forModel"
    | "modelNames"
    | "textNamer"
    | "fromServers"
    | "namesNow"
    | "searchTool"
    | "turnOn"
    | "turnedOn"
  >;
  // What the org and the space tell the agent beyond Mage's own prompt, given the tools offered,
  // and what the thread does about it.
  guidance?: (
    space: Space,
    offered: readonly AnyToolSpec[],
    thread: Thread,
    now: SpaceTools,
  ) => Promise<Guidance>;
  // What the thread's agent reads ahead of the thread itself; nothing when not given.
  before?: (thread: Thread) => Promise<ModelMessage[]>;
  // What a thread is told again once compacted, as its first message told it.
  reopens?: (thread: Thread) => Promise<Notice[]>;
  // Starts what follows a run that ended, inside the write that ends it, or what a thread whose
  // start was missed has waiting.
  advance?: (threadId: string, opts: { after?: Run }) => Promise<Run | null>;
  // Hears of each run that ended, with the run that follows it if any, inside the write that ends
  // it.
  ended?: (run: Run, next: Run | null) => Promise<void>;
  // Hears of each run whose end is kept, once the write that ended it commits.
  endKept?: (run: Run) => Promise<void>;
  // The thread whose agent started a subagent's thread, locked with it as a run of it ends.
  parentOf?: (threadId: string) => Promise<string | null>;
  // Threads whose agent has something to start on and no run under way, looked at each pass.
  stranded?: () => Promise<string[]>;
  logger: Logger;
  // What ties each run's span to the work that woke its thread; runs are not traced without it.
  traces?: RunTraces;
  // What a run stands on in its thread: the space, its org and settings, and whether it is
  // archived, read once each step.
  access: Pick<ThreadAccess, "agentScope">;
  now?: () => Date;
  // How long reply pieces gather before they are stored and announced together.
  flushMs?: number;
  // How long a claim holds without renewal.
  leaseMs?: number;
  // How often the worker looks for work nobody woke it for.
  pollMs?: number;
  // The most model steps one run takes before it stops for people to carry it on.
  maxSteps?: number;
  // How many times one input is tried before it is given up on.
  maxAttempts?: number;
  // Keeps the images models give back as files the thread holds; without it, they are dropped.
  files?: Pick<Files, "keep" | "link">;
}

export type RunWorker = ReturnType<typeof createRunWorker>;

type Failure = Omit<EventDataMap["run.failed"], "runId">;

// A failure whose message people see, and its kind when it has one.
export class RunFailure extends Error {
  readonly failure: Failure;

  constructor(failure: Failure | string) {
    const value = typeof failure === "string" ? { error: failure } : failure;
    super(value.error);
    this.failure = value;
  }
}

// What a failure says to people: its kind and what the provider or system said while replying with the model `ref`.
function failureOf(err: unknown, ref: string | null): RunFailure {
  if (err instanceof RunFailure) return err;
  const connection = ref ? connectionOf(ref) : undefined;
  const kinded = err instanceof ModelError ? err : null;
  if (!kinded) return new RunFailure({ error: messageOf(err), kind: "model_error" });
  return new RunFailure({
    error: kinded.summary ?? "",
    kind: kinded.kind,
    ...(connection && { connection }),
    detail: kinded.detail,
    ...(kinded.resetsAt && { resetsAt: kinded.resetsAt.toISOString() }),
  });
}

// Why a run was aborted from outside its stream.
type Abort = { kind: "lease" } | { kind: "shutdown" } | { kind: "cancel" };

// Thrown once the run waits for a decision on a tool call, or an answer, its lease let go.
class Waiting extends Error {}

// The message with its tool calls and results named as the model knows the tools.
function namedFor(message: ModelMessage, toModel: (id: string) => string): ModelMessage {
  switch (message.role) {
    case "assistant":
      return message.toolCalls
        ? {
            ...message,
            toolCalls: message.toolCalls.map((call) => ({ ...call, toolId: toModel(call.toolId) })),
          }
        : message;
    case "tool":
      return {
        ...message,
        results: message.results.map((result) => ({
          ...result,
          toolId: toModel(result.toolId),
          ...(result.tools && { tools: result.tools.map(toModel) }),
        })),
      };
    case "change":
      return message.tools ? { ...message, tools: message.tools.map(toModel) } : message;
    default:
      return message;
  }
}

// The calls a step asked for, by tool id, and what a hint is counted with of them.
interface Hinting {
  asked: string[];
  readOnly: (toolId: string) => boolean;
  subagents: boolean;
}

// What a run step reads of its thread at its start: the view it keeps, the tools it turned on.
interface RunContext {
  thread: Thread;
  space: Space;
  view: AgentView;
  deferral: { all: DeferredTool[]; on: Set<string>; turnedOn: ToolOn[]; left: DeferredTool[] };
  names: ModelNames;
  // The name the model calls a tool by in text written for it.
  named: (toolId: string) => string;
  // What the agent can use as of the step's start: calls are judged by the tools as they were
  // then, read once a call needs them.
  capabilities: AgentCapabilities;
  // What each tool is called now, read once the step asks for calls.
  titles?: (toolId: string) => ToolNames | null;
  before: ModelMessage[];
}

// Why a thread's agent takes a new view.
type ViewReason = EventDataMap["agent.viewed"]["reason"];

// Why the view the thread's agent reads is to be taken again in the space; null when it holds.
// Rows after the seq it was taken from count, so a reload made meanwhile is not lost.
function staleness(
  transcript: Pick<Transcript, "rows" | "view">,
  spaceId: string,
): ViewReason | null {
  const { rows, view } = transcript;
  if (!view) return "start";
  if (view.space !== spaceId) return "move";
  for (const row of rows) {
    if (row.seq <= view.seq) continue;
    if (row.kind === "compaction") return "compaction";
    // One with nobody named told of a retake already made.
    if (row.kind === "notice" && row.type === "reload" && row.actor) return "reload";
  }
  return null;
}

// The model a run replies with, and the thread's own model and effort it was chosen from.
interface Replying {
  model: OpenModel;
  effort: Thread["effort"];
  own: Pick<Thread, "model" | "effort">;
}

interface Running {
  run: Run;
  lease: Lease;
  // The model ref the run replies with, once chosen, and the effort it is asked for.
  ref: string | null;
  effort: Thread["effort"];
  // The context window of the model it replies with, when known.
  window?: number;
  controller: AbortController;
  done: Promise<void>;
  span: Span;
  // The thread whose agent started this one's, for a subagent's run.
  parent: string | null;
}

const AGENT = { kind: "agent" } as const;

type Part = "text" | "reasoning";

// A reply's stored parts: its reasoning, when it has any, then its answer. Reasoning its provider
// signed is kept block by block, as it goes back, with what streamed after the last signed block,
// as a reply cut short has, after them.
function replyParts(
  text: string,
  reasoning: string,
  durationMs?: number,
  signed: readonly SignedReasoning[] = [],
): ReplyPart[] {
  const streamed = signed
    .map((block) => block.text)
    .filter(Boolean)
    .join("\n\n");
  const rest = reasoning.startsWith(streamed)
    ? reasoning.slice(streamed.length).replace(/^\n\n/, "")
    : "";
  const blocks = [...signed, ...(rest ? [{ text: rest }] : [])];
  return [
    ...blocks.map((block, index) => ({
      type: "reasoning" as const,
      ...block,
      ...(index === 0 && durationMs !== undefined && { durationMs }),
    })),
    ...(text ? [{ type: "text" as const, text }] : []),
  ];
}

// Starts a run in a transaction that is appending to the thread; what it takes in at its start is
// for the caller to admit.
export async function startRun(runs: Pick<RunStore, "create">, append: Append, input: NewRun) {
  const run = await runs.create(input);
  await append({
    type: "run.created",
    actor: input.createdBy ? { kind: "user", userId: input.createdBy } : AGENT,
    data: {
      runId: run.id,
      reason: input.reason ?? null,
      continuesRunId: input.continuesRunId ?? null,
    },
  });
  return run;
}

function messageOf(err: unknown) {
  return err instanceof Error && err.message ? err.message : "The model did not answer.";
}

export function createRunWorker(options: RunWorkerOptions) {
  const { runs, calls, queue, threads, transcripts, spaceStore, deltas, log, signals, transact } =
    options;
  const { models, tools, logger } = options;
  const now = options.now ?? (() => new Date());
  const guidance = options.guidance ?? (() => NO_GUIDANCE);
  const { access } = options;
  const before = options.before ?? (() => []);
  const reopens = options.reopens ?? (async () => []);
  const { views } = options;
  const advance = options.advance ?? (async () => null);
  const parentOf = options.parentOf ?? (async () => null);
  const stranded = options.stranded ?? (async () => []);
  const leaseMs = options.leaseMs ?? 30_000;
  const pollMs = options.pollMs ?? 5_000;
  const flushMs = options.flushMs ?? 75;
  const maxSteps = options.maxSteps ?? 100;
  const maxAttempts = options.maxAttempts ?? 3;
  const owner = options.instanceId;
  const executions = new Map<string, Running>();
  let stopped = true;
  let unsubscribe: (() => void)[] = [];

  // The transcript of the run's branch.
  async function transcript(run: Pick<Run, "threadId" | "branchId">) {
    return (await transcripts.of(run.threadId, run.branchId)).transcript();
  }

  // The rows as the model reads them, with what its calls gave back, large or not.
  async function whole(rows: readonly TranscriptRow[]) {
    return wholeWhereRead(rows, transcripts.whole);
  }

  // Appends the run's events to its branch only while its lease holds; `also` names the other
  // threads the write may reach, locked with the run's in order.
  async function write<T>(
    lease: Lease,
    run: Pick<Run, "threadId" | "branchId">,
    work: (append: Append) => T,
    also: string[] = [],
  ) {
    return (
      await log.write(
        run.threadId,
        async (append) => work(append),
        run.branchId,
        also,
        async (withThread, notify) => runs.hold(lease, withThread, notify),
      )
    ).result;
  }

  // A write that may end the run: it holds the thread that started the run's thread as well, for
  // what is told there of the end.
  async function ending<T>(
    execution: Pick<Running, "run" | "lease" | "parent">,
    work: (append: Append) => T,
  ) {
    return write(execution.lease, execution.run, work, execution.parent ? [execution.parent] : []);
  }

  // Ends the run, closing its calls, then starts what follows and tells whoever needs to of its
  // end, all in the write under way, which holds the thread that started the run's thread too.
  async function end(
    lease: Lease,
    run: Run,
    append: Append,
    outcome: { status: EndStatus; failure?: Failure; usage?: ModelUsage },
    retry = false,
  ) {
    const { status, failure, usage } = outcome;
    // Its calls still open will not run.
    await calls.closeFor(run, append);
    const ended = await runs.end(lease, { status, usage });
    if (status === "failed") {
      await append({
        type: "run.failed",
        actor: AGENT,
        data: { runId: run.id, ...(failure ?? { error: "" }) },
      });
    } else if (status === "cancelled") {
      const by = ended.cancelRequestedBy;
      await append({
        type: "run.cancelled",
        actor: by ? { kind: "user", userId: by } : AGENT,
        data: { runId: run.id },
      });
    } else {
      await append({ type: "run.completed", actor: AGENT, data: { runId: run.id } });
    }
    // The same input again when it is to be retried; else whatever waited for it, where its
    // branch still takes runs.
    const next = retry
      ? await startRun(runs, append, {
          threadId: run.threadId,
          branchId: run.branchId,
          askedModel: run.askedModel,
          askedEffort: run.askedEffort,
          wokenBySeq: run.wokenBySeq,
          createdBy: null,
          continuesRunId: run.id,
          reason: "retry",
          attempt: run.attempt + 1,
        })
      : await advance(run.threadId, { after: ended });
    await options.ended?.(ended, next);
    return next !== null;
  }

  // The reply slots of one run: each model step reserves one when it starts and completes it when
  // it ends. The pieces of a reply, of its reasoning and of its answer, are stored and announced in
  // small batches as they arrive, and dropped once the completed reply holds the whole text. How
  // long the model reasoned runs from its first reasoning piece to the first piece of its answer.
  function replies(execution: Running) {
    const { run, lease, controller } = execution;
    let open: {
      id: string;
      text: string;
      reasoning: string;
      stored: number;
      buffer: string[];
      // What the buffered pieces are of.
      part: Part;
      reasoningFrom: number | null;
      reasoningMs: number | null;
      // The blocks of its reasoning the provider signed, as each ended.
      signed: SignedReasoning[];
      // Set once the model ended the step that writes it with no calls, with the step's token
      // use: it is completed by the next write that needs it, which may also end the run.
      ended: ModelUsage | null;
      // The context window of the model that writes it, when known.
      window: number | undefined;
      // The images the model gave back, until kept as files as its step ends, then the files.
      given: ProducedFile[];
      files: FilePart[];
    } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The batches being stored, one after another: a reply is completed only after the last of
    // them, so that no piece is stored or announced after the reply that holds it whole.
    let flushing: Promise<void> = Promise.resolve();

    // Waits for the batches being stored, and stores no more until the next is gathered. Called
    // before the write that closes the reply, never inside it: a batch is stored in a write of its
    // own, which would wait for the closing one.
    async function settled() {
      clearTimeout(timer);
      timer = undefined;
      await flushing;
    }

    function flush() {
      flushing = flushing.then(store);
      return flushing;
    }

    async function store() {
      clearTimeout(timer);
      timer = undefined;
      if (!open || open.buffer.length === 0) return;
      const batch = {
        messageId: open.id,
        index: open.stored,
        texts: open.buffer,
        ...(open.part === "reasoning" && { part: open.part }),
      };
      open.stored += batch.texts.length;
      open.buffer = [];
      try {
        const current = await transact(async () => {
          const held = await runs.hold(lease);
          await deltas.append(run.threadId, batch);
          signals.publish(run.threadId, {
            kind: "delta",
            messageId: batch.messageId,
            upto: batch.index + batch.texts.length,
          });
          return held;
        });
        stopIfAsked(execution, current);
      } catch (err) {
        if (!(err instanceof LeaseLost)) logger.error({ err, runId: run.id }, "reply pieces lost");
        controller.abort({ kind: "lease" } satisfies Abort);
      }
    }

    // Appends the open reply's completion, if any, and drops its pieces, inside a write that
    // follows `settled`. One the model ended is completed, whatever stopped the run since. A step
    // that `compacts` is told no level of the context it used, which the compaction ends; one
    // that asked for calls may be given a hint with it, by what `hinting` says of them.
    async function close(
      append: Append,
      given: ReplyStatus,
      stepUsage?: ModelUsage,
      compacts = false,
      hinting?: Hinting,
    ) {
      clearTimeout(timer);
      timer = undefined;
      if (!open) return;
      const { id, text, reasoning, reasoningFrom, signed, ended, window, files } = open;
      const status = ended ? "completed" : given;
      const usage = stepUsage ?? ended ?? undefined;
      const durationMs = open.reasoningMs ?? (reasoningFrom && now().getTime() - reasoningFrom);
      // Let go of once the write is kept: a write run again closes the reply again.
      const closing = open;
      options.afterCommit(() => {
        if (open === closing) open = null;
      });
      await deltas.remove(id);
      // What the agent was told of its context before this step.
      const before = usage && window && !compacts ? await transcript(run) : null;
      await append({
        type: "message.completed",
        actor: AGENT,
        data: {
          messageId: id,
          runId: run.id,
          parts: [...replyParts(text, reasoning, durationMs ?? undefined, signed), ...files],
          status,
          ...(usage && { usage }),
          ...(usage && window && { contextWindow: window }),
        },
      });
      if (files.length > 0) {
        await options.files?.link(
          run.threadId,
          files.map((file) => file.fileId),
        );
      }
      if (before) {
        const used = usage!.inputTokens + usage!.outputTokens;
        await tellContext(before, { used, window: window! }, hinting);
      }
    }

    // Tells the agent, quietly and in the write under way, of a level of its context it passed
    // with the step that used `now`, and gives it a hint due by that step's count.
    async function tellContext(
      before: Transcript,
      now: { used: number; window: number },
      hinting?: Hinting,
    ) {
      const notice = thresholdNotice(run.threadId, before.context, now);
      if (notice) {
        const compactedAt = latestCompaction(before.rows)?.seq ?? 0;
        await queue.enqueue(
          run.threadId,
          { kind: "notice", notice },
          { branchId: run.branchId, key: thresholdKey(run.branchId, compactedAt, notice) },
        );
      }
      if (!hinting) return;
      const noticed = notice?.context?.level ?? before.context?.noticed ?? 0;
      const hint = hintNotice(run.threadId, before.rows, run.id, { ...hinting, noticed, ...now });
      if (!hint) return;
      await queue.enqueue(
        run.threadId,
        { kind: "notice", notice: hint },
        { branchId: run.branchId, key: hintKey(run.id, before.rows) },
      );
    }

    async function start() {
      const id = ulid();
      await settled();
      await write(lease, run, async (append) => {
        await close(append, "completed");
        await append({
          type: "message.started",
          actor: AGENT,
          data: {
            messageId: id,
            runId: run.id,
            ...(execution.ref && { model: execution.ref }),
            ...(execution.effort && { effort: execution.effort }),
          },
        });
      });
      open = {
        id,
        text: "",
        reasoning: "",
        stored: 0,
        buffer: [],
        part: "text",
        reasoningFrom: null,
        reasoningMs: null,
        signed: [],
        ended: null,
        window: execution.window,
        given: [],
        files: [],
      };
      return id;
    }

    return {
      start,
      async add(text: string, part: Part = "text") {
        if (!open) await start();
        const reply = open!;
        // A batch holds pieces of one part.
        if (reply.part !== part) await flush();
        reply.part = part;
        if (part === "reasoning") {
          reply.reasoning += text;
          reply.reasoningFrom ??= now().getTime();
        } else {
          reply.text += text;
          if (reply.reasoningFrom !== null) {
            reply.reasoningMs ??= now().getTime() - reply.reasoningFrom;
          }
        }
        reply.buffer.push(text);
        timer ??= setTimeout(flush, flushMs);
      },
      // Takes a block of reasoning the provider signed as it ended, kept with the reply.
      async sign(block: SignedReasoning) {
        if (!open) await start();
        open!.signed.push(block);
      },
      // Takes an image the model gave back, kept as a file once its step ends.
      async file(data: Uint8Array<ArrayBuffer>) {
        if (!open) await start();
        open!.given.push({ data });
      },
      // Keeps the images given so far as files, before the write that completes the reply.
      async keep() {
        const reply = open;
        if (!reply || reply.given.length === 0) return;
        const given = reply.given;
        reply.given = [];
        reply.files.push(...((await options.files?.keep(given)) ?? []));
      },
      async complete(usage: ModelUsage, compacts: boolean, hinting?: Hinting) {
        await settled();
        await write(lease, run, async (append) =>
          close(append, "completed", usage, compacts, hinting),
        );
      },
      // Notes that the model ended the reply's step with no calls, leaving its completion to
      // the next write that needs it.
      end(usage: ModelUsage) {
        if (open) open.ended = usage;
      },
      // Whether the reply's step ended and its completion is not written yet.
      ended() {
        return !!open?.ended;
      },
      // Completes the ended reply inside the write under way, when there is one.
      async closeEnded(append: Append) {
        if (open?.ended) await close(append, "completed");
      },
      // Completes the reply and, in the same write, whatever `then` does after it; what that
      // answers.
      async closeAnd<T>(then: (append: Append) => Promise<T>) {
        await settled();
        return ending(execution, async (append) => {
          await close(append, "completed");
          return then(append);
        });
      },
      settled,
      close,
    };
  }

  // Whether the run was asked to stop, or is already aborted; a stop seen is aborted once the
  // write under way is kept, so a write run again aborts nothing twice.
  function stopIfAsked(execution: Running, run: Pick<Run, "cancelRequestedAt">) {
    const { controller } = execution;
    if (run.cancelRequestedAt && !controller.signal.aborted) {
      options.afterCommit(() => {
        if (!controller.signal.aborted) controller.abort({ kind: "cancel" } satisfies Abort);
      });
      return true;
    }
    return controller.signal.aborted;
  }

  // At a step boundary: stops the run when asked to, otherwise takes in the waiting messages
  // (all of them before the first model call, afterwards only those sent to steer) in the order
  // they were sent, then every notice waiting, and returns them, the notices as one.
  // Those asking to compact the thread wait for runs of their own.
  // A reply whose step ended is completed before what is taken in after it.
  async function boundary(
    execution: Running,
    all: boolean,
    reply?: ReturnType<typeof replies>,
  ): Promise<ModelMessage[]> {
    const { run, lease, controller } = execution;
    await reply?.settled();
    const admitted = await write(lease, run, async (append) => {
      if (stopIfAsked(execution, await runs.hold(lease))) return [];
      const taken = await queue.admission.admit(run, all ? "all" : "steering", {
        before: async () => reply?.closeEnded(append),
      });
      const people = taken.flatMap((input) => (input.message ? [input.message] : []));
      const notices = taken.flatMap((input) => (input.notice ? [input.notice] : []));
      return [
        ...people.map(humanMessage),
        ...(notices.length > 0 ? [noticesMessage(notices)] : []),
      ];
    });
    if (controller.signal.aborted) throw controller.signal.reason;
    return admitted;
  }

  // Ends the run as completed inside the write under way, once the model ended with a step that
  // made no calls, unless a message sent to steer or a notice that wakes the agent waits, or it
  // was asked to stop; whether it did. A notice that does not wake it waits for the next run. The reply that step wrote is completed in the same write, so the two
  // are kept, and shown, together.
  async function endIfDone(execution: Running, append: Append, usage: ModelUsage) {
    const { run, lease } = execution;
    if (stopIfAsked(execution, await runs.hold(lease))) return false;
    const steers = (await queue.admission.admissible(run.threadId, run.branchId)).some(
      (input) =>
        (input.kind === "notice" && input.wake) ||
        (input.delivery === "steer" && !(input.message && asksToCompact(input.message))),
    );
    if (steers) return false;
    await end(lease, run, append, { status: "completed", usage });
    return true;
  }

  // The model the thread replies with now, opened.
  async function replying(
    execution: Running,
    scope: AgentScope,
    thread: Thread,
  ): Promise<Replying> {
    // A model turned off, or gone with its provider, gives way to the space's default, then the
    // org's, each with its own effort; opening the one named fails the run saying why when none
    // can reply. A run asked to reply with a model of its own does so in place of the thread's.
    const own = { model: thread.model, effort: thread.effort };
    const { askedModel, askedEffort } = execution.run;
    const opened = await models.pickReply(
      scope.space,
      askedModel ? { model: askedModel, effort: askedEffort } : own,
      scope.settings,
    );
    if (!opened) throw new RunFailure({ error: "", kind: "no_model" });
    const { picked } = opened;
    const ref = picked.used?.ref ?? picked.chosen.ref;
    execution.ref = ref;
    execution.effort = picked.effort;
    const model = await opened.open();
    execution.window = model.contextWindow;
    await runs.setModel(execution.lease, ref);
    return { model, effort: picked.effort, own };
  }

  // The MCP tools the view leaves out of the model's requests until the thread turns them on:
  // all of them, those turned on, in the order they were, and those still left out.
  async function deferralOf(threadId: string, view: AgentView) {
    const all = view.deferred;
    const ids = new Set(all.map((tool) => tool.id));
    const turnedOn = (await tools.turnedOn(threadId)).filter((tool) => ids.has(tool.id));
    const on = new Set(turnedOn.map((tool) => tool.id));
    return { all, on, turnedOn, left: all.filter((tool) => !on.has(tool.id)) };
  }

  // What the step's calls are decided with.
  function callContext(ctx: RunContext): CallContext {
    const { thread, space, capabilities } = ctx;
    return { thread, space, capabilities };
  }

  // What the calls the step asks for are recorded with, outside the write that records them.
  async function requestContext(ctx: RunContext): Promise<RequestContext> {
    ctx.titles ??= await tools.namesNow(ctx.space, (await ctx.capabilities.tools()).now);
    const { deferral, titles, names } = ctx;
    return { ...callContext(ctx), left: deferral.left, titles, names };
  }

  // What a step's hint is counted with: the tools it asked for, which of them only read, and
  // whether the agent may start a subagent.
  async function hinting(ctx: RunContext, asked: readonly ModelToolCall[]): Promise<Hinting> {
    const { now, offered } = await ctx.capabilities.tools();
    const readOnly = new Set(
      now.every.filter((spec) => spec.annotations?.readOnlyHint === true).map((spec) => spec.name),
    );
    return {
      asked: asked.map((call) => call.toolId),
      readOnly: (toolId) => readOnly.has(toolId),
      subagents: offered.some((spec) => spec.name === START_SUBAGENT),
    };
  }

  // The run as its calls are made and run for it, held under its lease.
  function holdOf(execution: Running): RunHold {
    const { run, lease } = execution;
    return {
      run,
      hold: async (withThread?: boolean, notify?: SQL) => runs.hold(lease, withThread, notify),
      ref: execution.ref,
    };
  }

  // The run's first open call that may run now; when none may and some wait for a person, the
  // run waits.
  async function nextCall(execution: Running, ctx: RunContext) {
    const { run, lease, controller } = execution;
    const next = await write(lease, run, async () => {
      if (stopIfAsked(execution, await runs.hold(lease))) return null;
      const found = await calls.next(holdOf(execution), callContext(ctx));
      // A run asked to stop since it last looked may not wait: it ends here instead.
      if (found === "wait" && !(await runs.wait(lease))) {
        stopIfAsked(execution, { cancelRequestedAt: now() });
        return null;
      }
      return found;
    });
    if (controller.signal.aborted) throw controller.signal.reason;
    if (next === "wait") throw new Waiting();
    return next;
  }

  // Runs the run's open calls that may run, one at a time in order, until none is left, answering
  // whether any ran; throws Waiting when some wait for a decision. `request` gives a tool what the
  // thread's next model call would send.
  async function settle(
    execution: Running,
    ctx: RunContext,
    request: () => Promise<ThreadRequest>,
  ) {
    const { run, lease } = execution;
    let ran = false;
    for (let next = await nextCall(execution, ctx); next; next = await nextCall(execution, ctx)) {
      ran = true;
      await calls.run(next, holdOf(execution), {
        step: callContext(ctx),
        signal: execution.controller.signal,
        threadRequest: request,
        named: ctx.named,
        names: ctx.names,
        deferral: async () => deferralOf(run.threadId, ctx.view),
        turnOn: async (callId, ids) =>
          write(lease, run, async () => tools.turnOn(run.threadId, callId, ids)),
      });
    }
    return ran;
  }

  // What the thread's next model call sends: its messages now, with the prompt and tools of the
  // view it keeps. MCP tools stay out of the request until the model turns them on with the tool
  // search; the prompt lists them all, on or not. The model knows tools by the view's names.
  async function threadRequest(
    execution: Running,
    ctx: RunContext,
    model: Replying,
  ): Promise<ThreadRequest> {
    return requestOf(ctx, (await transcript(execution.run)).rows, model.effort, execution.run.id);
  }

  // The view of the space as it is now: what the thread's agent is told, the tools it is sent and
  // those left out until searched for, and what the model calls each.
  async function viewNow(
    space: Space,
    thread: Thread,
    { now, offered }: AgentTools,
  ): Promise<AgentView> {
    const names = await tools.modelNames(space, now);
    const all = await tools.fromServers(space, names, now);
    const named = tools.textNamer(names);
    // The search only where there is something to search.
    const available = offered.filter((spec) => spec.deferral !== "search" || all.length > 0);
    const searchable = new Set(all.map((tool) => tool.id));
    const forModel = (specs: AnyToolSpec[]) =>
      tools.forModel(specs, named).map((tool) => ({ ...tool, id: names.toModel(tool.id) }));
    return {
      instructions: instructionsFor({
        ...(await guidance(space, available, thread, now)),
        toolName: named,
        ...(all.length && { deferredTools: deferredByServer(all) }),
      }),
      tools: forModel(available.filter((spec) => !searchable.has(spec.name))),
      searchable: forModel(available.filter((spec) => searchable.has(spec.name))),
      search: names.toModel(tools.searchTool() ?? ""),
      deferred: all,
      names: now.every.map((spec) => [spec.name, names.toModel(spec.name)]),
    };
  }

  // The view the thread reads, taken again once stale, from what the step can use, and kept for the
  // run's branch.
  async function viewOf(
    run: Pick<Run, "threadId" | "branchId">,
    space: Space,
    thread: Thread,
    capabilities: AgentCapabilities,
    execution?: Running,
  ): Promise<AgentView> {
    const fold = await transcripts.of(run.threadId, run.branchId);
    const from = fold.last;
    const folded = fold.transcript();
    const kept = folded.view;
    const reason = staleness(folded, thread.spaceId) ?? "start";
    const before = kept && (await views.get(kept.hash));
    if (reason === "start" && kept && before) return before;
    const taken = await views.put(await viewNow(space, thread, await capabilities.tools()));
    if (!execution) return taken.view;
    await write(execution.lease, execution.run, async (append) => {
      await append({
        type: "agent.viewed",
        actor: AGENT,
        data: { view: taken.hash, reason, space: thread.spaceId, from },
      });
    });
    return taken.view;
  }

  // What a run step reads at its start: the view the thread keeps, the tools it turned on, and
  // what it reads ahead of the thread. A change made during the step takes effect at the next.
  async function contextFor(
    space: Space,
    thread: Thread,
    view: AgentView,
    capabilities: AgentCapabilities,
  ): Promise<RunContext> {
    const names = namesOf(view);
    return {
      thread,
      space,
      view,
      deferral: await deferralOf(thread.id, view),
      names,
      named: tools.textNamer(names),
      capabilities,
      before: await before(thread),
    };
  }

  // What a model call would send for the rows, with the effort, as the run named sends it.
  async function requestOf(
    ctx: RunContext,
    rows: readonly TranscriptRow[],
    effort: Thread["effort"],
    runId?: string,
  ): Promise<ThreadRequest> {
    const { thread, view, deferral, names, named } = ctx;
    const { messages, firstEffort } = contextOf(
      await whole(rows),
      { ...NO_GUIDANCE, toolName: named },
      ctx.before,
      deferral.turnedOn,
      effort,
    );
    const search = tools.searchTool();
    // Each search's result with the tools it found, so a host can give them back with it.
    const withFound = (message: ModelMessage): ModelMessage =>
      message.role === "tool"
        ? {
            ...message,
            results: message.results.map((result) =>
              result.toolId === search
                ? { ...result, tools: foundIn(result.output, deferral.all) }
                : result,
            ),
          }
        : message;
    return {
      instructions: view.instructions,
      messages: messages.map((message) => namedFor(withFound(message), names.toModel)),
      sessionId: thread.id,
      ...(runId && { runId }),
      ...(effort && { effort }),
      ...(firstEffort && { firstEffort }),
      tools: view.tools,
      searchable: view.searchable,
      toolsOn: deferral.turnedOn.map((tool) => names.toModel(tool.id)),
      search: view.search,
      toolName: names.toModel,
    };
  }

  // The message that woke the run when it asks to compact the thread, and so the run is one that
  // compacts it; null otherwise.
  async function compactionAsked(run: Run) {
    const woke = await threads.eventAt(run.threadId, run.wokenBySeq);
    if (woke?.type !== "message") return null;
    if (woke.actor.kind !== "user" || !woke.data.command) return null;
    return asksToCompact(woke.data)
      ? { id: woke.id, by: woke.actor, focus: woke.data.command.args }
      : null;
  }

  // Compacts the thread with its model for whoever asked, taking in their message if it still
  // waits, and tells it again what its first message brought. With nothing to summarise, it
  // leaves the thread as it is.
  async function compactFor(
    execution: Running,
    scope: AgentScope,
    thread: Thread,
    model: Replying,
    asked: NonNullable<Awaited<ReturnType<typeof compactionAsked>>>,
  ) {
    const { run, lease, controller } = execution;
    const { space } = scope;
    const capabilities = agentCapabilities(tools, scope, thread);
    const view = await viewOf(run, space, thread, capabilities, execution);
    await write(lease, run, async () => {
      if (stopIfAsked(execution, await runs.hold(lease))) return;
      await queue.admission.admit(run, { ids: [asked.id] });
    });
    if (controller.signal.aborted) throw controller.signal.reason;
    const reopening = await reopens(thread);
    const { rows, context } = await transcript(run);
    await compact({
      threadId: run.threadId,
      rows: await whole(rows),
      ...(context && { used: context.used }),
      model: model.model,
      request: await threadRequest(
        execution,
        await contextFor(space, thread, view, capabilities),
        model,
      ),
      ...(asked.focus && { focus: asked.focus }),
      actor: asked.by,
      write: async (work) =>
        write(lease, run, async (append) => {
          const done = await work(append);
          for (const notice of reopening) {
            await queue.enqueue(
              run.threadId,
              { kind: "notice", notice },
              { branchId: run.branchId },
            );
          }
          return done;
        }),
      signal: controller.signal,
    });
  }

  // Adds each step's token use to `usage`. Whether it ended the run.
  async function drive(
    execution: Running,
    reply: ReturnType<typeof replies>,
    usage: ModelUsage,
  ): Promise<boolean> {
    const { run, controller } = execution;
    const thread = await threads.find(run.threadId);
    const scope = thread && (await access.agentScope(thread));
    if (!thread || !scope) throw new LeaseLost(run.id);
    const { space } = scope;
    // A run claimed where the agent may not run, in a space in trash or archived, stops unstarted.
    if (space.trashedAt || scope.archived) {
      controller.abort({ kind: "cancel" } satisfies Abort);
      throw controller.signal.reason;
    }
    let model = await replying(execution, scope, thread);
    const asked = await compactionAsked(run);
    if (asked) {
      await compactFor(execution, scope, thread, model, asked);
      return false;
    }
    // A run queued again after a decision takes in only the messages sent to steer it.
    const resumed = (await transcript(execution.run)).rows.some(
      (row) => row.kind === "tool" && row.runId === run.id && (!row.background || !!row.moved),
    );

    // Each step reads what the agent can use again, so a change made meanwhile counts from it on.
    const contextNow = async (current: Thread) => {
      const capabilities = agentCapabilities(tools, scope, current);
      const view = await viewOf(run, space, current, capabilities, execution);
      return contextFor(space, current, view, capabilities);
    };
    // What a tool is given of the thread's next model call is as the step it runs in reads it.
    let ctx: RunContext | null = null;
    const nextRequest = async () =>
      threadRequest(execution, (ctx ??= await contextNow(thread)), model);
    let steps = 0;
    // What the calls gave back goes to the model before the run ends.
    let answer = resumed;
    // Each model call is followed by another while steering messages keep arriving, or while
    // tool calls have results to give back.
    for (let call = 0; steps < maxSteps; call += 1) {
      // A view taken now, and the reload it tells of, come before what the boundary takes in.
      const capabilities = ctx ? undefined : agentCapabilities(tools, scope, thread);
      const view = capabilities && (await viewOf(run, space, thread, capabilities, execution));
      const admitted = await boundary(execution, call === 0 && !resumed);
      // A run resumed after waiting reads its context again before its calls go on, and keeps it
      // for its first model call unless they ran.
      const fresh = !ctx;
      ctx ??= await contextFor(space, thread, view!, capabilities!);
      const ran = await settle(execution, ctx, nextRequest);
      if (call > 0 && admitted.length === 0 && !answer) break;
      answer = false;
      // A tool that changed the thread's model or effort changes what replies from here, so the
      // thread is read again once any have run; before then it is as this step read it.
      const current = call === 0 && !ran ? thread : ((await threads.find(thread.id)) ?? thread);
      if (current.model !== model.own.model || current.effort !== model.own.effort) {
        model = await replying(execution, scope, current);
      }
      if (!fresh || ran) ctx = await contextNow(current);
      const { names } = ctx;
      const asked: (ModelToolCall & { messageId: string })[] = [];
      let messageId = "";
      const stream = model.model.stream(
        {
          ...modelPart(await threadRequest(execution, ctx, model)),
          maxSteps: maxSteps - steps,
          beforeStep: async () => boundary(execution, false, reply),
        },
        controller.signal,
      );
      for await (const event of stream) {
        switch (event.type) {
          case "step-start":
            steps += 1;
            messageId = await reply.start();
            break;
          case "delta":
            await reply.add(event.text);
            break;
          case "reasoning":
            await reply.add(event.text, "reasoning");
            break;
          case "reasoning-signed": {
            const { type: _type, ...block } = event;
            await reply.sign(block);
            break;
          }
          case "file":
            await reply.file(event.data);
            break;
          case "tool-call": {
            const { type: _type, ...call } = event;
            asked.push({
              ...call,
              toolId: names.fromModel(call.toolId) ?? call.toolId,
              messageId,
            });
            break;
          }
          case "step-end":
            addUsage(usage, event.usage);
            await reply.keep();
            if (asked.length > 0) {
              await reply.complete(
                event.usage,
                asked.some((call) => call.toolId === COMPACT_TOOL),
                await hinting(ctx, asked),
              );
            } else reply.end(event.usage);
            break;
        }
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      if (
        reply.ended() &&
        (await reply.closeAnd(async (append) => endIfDone(execution, append, usage)))
      )
        return true;
      if (asked.length > 0) {
        await calls.request(holdOf(execution), asked, await requestContext(ctx));
        await settle(execution, ctx, nextRequest);
        answer = true;
      }
    }
    // A run that used all its steps stops where it is, for people to carry it on.
    if (steps >= maxSteps) throw new RunFailure({ error: "", kind: "step_limit" });
    return false;
  }

  async function execute(execution: Running) {
    const { run, lease, controller, span } = execution;
    const reply = replies(execution);
    const usage: ModelUsage = { inputTokens: 0, outputTokens: 0 };
    // How the run's span ends: completed, failed, cancelled, waiting, or left to recovery.
    let outcome = "completed";
    try {
      if (!(await drive(execution, reply, usage))) {
        await reply.settled();
        await ending(execution, async (append) => {
          await reply.close(append, "completed");
          await end(lease, run, append, { status: "completed", usage });
        });
      }
      await kept(run);
    } catch (err) {
      if (err instanceof Waiting) {
        outcome = "waiting";
        logger.info({ runId: run.id }, "run waits for a decision");
        return;
      }
      const abort = controller.signal.aborted ? (controller.signal.reason as Abort) : null;
      if (abort?.kind === "cancel") {
        outcome = "cancelled";
        try {
          await reply.settled();
          await ending(execution, async (append) => {
            await reply.close(append, "interrupted");
            await end(lease, run, append, { status: "cancelled", usage });
          });
          await kept(run);
        } catch (writeErr) {
          if (writeErr instanceof LeaseLost)
            logger.warn({ runId: run.id }, "run end not saved: lease lost");
          else logger.error({ err: writeErr }, "run end not saved");
        }
        return;
      }
      if (err instanceof LeaseLost || abort) {
        outcome = "left";
        // A server stopping lets the run go at once, for the next to take over.
        if (abort?.kind === "shutdown") await runs.expire(lease);
        logger.info({ runId: run.id, reason: abort?.kind ?? "lease" }, "run left to recovery");
        return;
      }
      if (!(err instanceof RunFailure)) logger.warn({ err, runId: run.id }, "run failed");
      const { failure } = failureOf(err, execution.ref);
      outcome = "failed";
      span.setStatus({ code: SpanStatusCode.ERROR, message: failureSentence(failure) });
      if (failure.kind) span.setAttribute("run.error_kind", failure.kind);
      try {
        await reply.settled();
        await ending(execution, async (append) => {
          await reply.close(append, "failed");
          await end(lease, run, append, { status: "failed", failure, usage });
        });
        await kept(run);
      } catch (writeErr) {
        if (writeErr instanceof LeaseLost)
          logger.warn({ runId: run.id }, "run end not saved: lease lost");
        else logger.error({ err: writeErr }, "run end not saved");
      }
    } finally {
      executions.delete(run.id);
      span.setAttributes({
        "run.outcome": outcome,
        ...(execution.ref && { "run.model": execution.ref }),
        "gen_ai.usage.input_tokens": usage.inputTokens,
        "gen_ai.usage.output_tokens": usage.outputTokens,
      });
      span.end();
      options.traces?.ended(run.id);
      // The run that follows this one, if any, is linked to it.
      options.traces?.caused(run.threadId, true);
      strandedMaybe = true;
      await tick();
    }
  }

  // Fails running runs nobody holds any more: those whose lease ran out. Another instance may hold
  // the rest. Each is tried again until its input has failed too many times.
  async function recover() {
    for (const stale of await runs.stale()) {
      const run = await runs.takeOver(stale.id, owner, leaseMs);
      if (!run) continue;
      const lease = { runId: run.id, owner, epoch: run.leaseEpoch };
      const retry = run.attempt < maxAttempts;
      const failure: Failure = { error: "", kind: retry ? "interrupted" : "gave_up" };
      try {
        await ending({ run, lease, parent: await parentOf(run.threadId) }, async (append) => {
          for (const row of (await transcript(run)).rows) {
            if (row.kind !== "agent" || row.runId !== run.id || row.status !== "streaming") {
              continue;
            }
            const { text, reasoning } = await deltas.partsOf(row.id);
            await deltas.remove(row.id);
            await append({
              type: "message.completed",
              actor: AGENT,
              data: {
                messageId: row.id,
                runId: run.id,
                parts: replyParts(text, reasoning),
                status: "failed",
              },
            });
          }
          await end(lease, run, append, { status: "failed", failure }, retry);
        });
        await kept(run);
        if (!retry) logger.warn({ runId: run.id, attempt: run.attempt }, "run input given up on");
      } catch (err) {
        logger.error({ err, runId: run.id }, "run recovery failed");
      }
    }
  }

  // Tells whoever needs to of the run whose end was kept; what they do with it is theirs to get
  // right.
  async function kept(run: Run) {
    try {
      await options.endKept?.((await runs.find(run.id)) ?? run);
    } catch (err) {
      logger.error({ err, runId: run.id }, "run end not told");
    }
  }

  // The run's span: in the trace of what woke its thread, or none when not traced.
  async function spanOf(run: Run) {
    if (!options.traces) return trace.wrapSpanContext(INVALID_SPAN_CONTEXT);
    const thread = await threads.find(run.threadId);
    const space = thread && (await spaceStore.find(thread.spaceId));
    return options.traces.start(run, {
      "thread.id": run.threadId,
      "run.id": run.id,
      "run.attempt": run.attempt,
      ...(run.reason && { "run.reason": run.reason }),
      ...(space && { "space.id": space.id, "org.id": space.orgId }),
    });
  }

  async function begin(run: Run) {
    const span = await spanOf(run);
    const execution: Running = {
      run,
      lease: { runId: run.id, owner, epoch: run.leaseEpoch },
      ref: null,
      effort: null,
      controller: new AbortController(),
      done: Promise.resolve(),
      span,
      parent: await parentOf(run.threadId),
    };
    executions.set(run.id, execution);
    // Claimed: the run's thread now shows the agent replying.
    signals.changed({ threadId: run.threadId });
    // A claim can happen while a request is handled; the run is traced apart from it.
    const release = transcripts.hold(run.threadId);
    execution.done = context
      .with(trace.setSpan(ROOT_CONTEXT, span), () => execute(execution))
      .finally(release);
  }

  // Whether the next pass looks for stranded threads: set by what may leave one, a wake of a
  // thread with no run under way here, a run's end, which frees a place for its siblings, and
  // every poll. A wake of a thread whose run is under way here is that run's to take in.
  let strandedMaybe = false;

  // Starts the threads with something to start on and nothing under way, whatever start was missed,
  // when something may have left one; then claims and begins the runs waiting. One pass at a time,
  // and asked for while one is under way, that one goes round once more. Wakes ask for this, so
  // they pay for no recovery.
  const claims = options.sync.ticker("runs", async () => {
    if (stopped) return;
    if (strandedMaybe) {
      strandedMaybe = false;
      for (const threadId of await stranded()) {
        try {
          await advance(threadId, {});
        } catch (err) {
          logger.error({ err, threadId }, "stranded thread not started");
        }
      }
    }
    for (let run = await runs.claim(owner, leaseMs); run; run = await runs.claim(owner, leaseMs)) {
      await begin(run);
    }
  });
  const tick = () => claims.now();

  // Every poll, and at once when signals may have been missed: fails the runs others left, then
  // looks for stranded threads and claims. A run whose holder died is failed at most a poll after
  // its lease runs out.
  const sweeps = options.sync.ticker(
    "run-sweep",
    async () => {
      if (stopped) return;
      await recover();
      strandedMaybe = true;
      await tick();
    },
    pollMs,
  );

  // Keeps the leases of the runs in progress here, letting go of any no longer this worker's. What
  // others left is the sweep's.
  const keeper = options.sync.keeper({
    name: "runs",
    everyMs: leaseMs / 3,
    held: () => executions.values(),
    renew: async (execution: Running) => {
      try {
        stopIfAsked(execution, await runs.renew(execution.lease, leaseMs));
        return true;
      } catch (err) {
        if (!(err instanceof LeaseLost)) {
          logger.error({ err, runId: execution.run.id }, "lease renewal failed");
        }
        return false;
      }
    },
    onLost: (execution: Running) => {
      execution.controller.abort({ kind: "lease" } satisfies Abort);
    },
  });

  return {
    // Fails the runs a stopped server left running whose leases have expired. Call before serving
    // and starting; the worker looks again every poll.
    async recover() {
      await recover();
    },

    // The model the thread replies with, opened, and what its next call would send were the
    // branch to end at the row, or at its last when none is named: the start of what is asked
    // about that row from outside the thread's runs, so that it reads what the provider's prompt
    // cache holds of the thread.
    async requestAt(threadId: string, branchId: string, rowId?: string) {
      const thread = await threads.find(threadId);
      const scope = thread && (await access.agentScope(thread));
      if (!thread || !scope) throw new RunFailure({ error: "", kind: "gone" });
      const { space } = scope;
      const capabilities = agentCapabilities(tools, scope, thread);
      const opened = await models.pickReply(
        space,
        { model: thread.model, effort: thread.effort },
        scope.settings,
      );
      if (!opened) throw new RunFailure({ error: "", kind: "no_model" });
      const { picked } = opened;
      const ref = picked.used?.ref ?? picked.chosen.ref;
      const model = await opened.open();
      const { rows } = await transcript({ threadId, branchId });
      const index = rowId === undefined ? -1 : rows.findIndex((row) => row.id === rowId);
      const read = await whole(rows.slice(0, index === -1 ? rows.length : index + 1));
      return {
        model,
        ref,
        rows: read,
        request: await requestOf(
          await contextFor(
            space,
            thread,
            await viewOf({ threadId, branchId }, space, thread, capabilities),
            capabilities,
          ),
          read,
          picked.effort,
        ),
      };
    },

    async start() {
      if (!stopped) return;
      stopped = false;
      const woken = async (threadId: string) => {
        // Whatever woke the thread is linked from its next run, and from the one under way.
        const cause = options.traces?.caused(threadId);
        let underWay = false;
        for (const execution of executions.values()) {
          if (execution.run.threadId !== threadId) continue;
          underWay = true;
          // Not the run's own work, as when one of its tools wakes its thread.
          const own = cause?.context.traceId === execution.span.spanContext().traceId;
          if (cause && !own) execution.span.addLink(cause);
          try {
            stopIfAsked(execution, await runs.hold(execution.lease));
          } catch (err) {
            if (!(err instanceof LeaseLost)) logger.error({ err }, "stop check failed");
          }
        }
        if (!underWay) strandedMaybe = true;
        await tick();
      };
      const wakes = signals.onWake(
        (threadId) =>
          void woken(threadId).catch((err: unknown) => logger.error({ err }, "wake failed")),
      );
      // What may have been missed is looked for at once.
      const gaps = signals.onGap(() => {
        void sweeps.now();
        void keeper.beat();
      });
      unsubscribe = [wakes, gaps];
      await keeper.start();
      await claims.start();
      await sweeps.start();
    },

    // Stops claiming and lets the runs in progress go, for recovery here or elsewhere.
    async stop() {
      stopped = true;
      await sweeps.stop();
      await claims.stop();
      await keeper.stop();
      for (const stop of unsubscribe) stop();
      unsubscribe = [];
      for (const execution of executions.values()) {
        execution.controller.abort({ kind: "shutdown" } satisfies Abort);
      }
      await Promise.allSettled([...executions.values()].map((execution) => execution.done));
    },

    // Resolves once no run is in progress and none is waiting to be claimed or started.
    async idle() {
      strandedMaybe = true;
      for (;;) {
        await tick();
        if (executions.size === 0) return;
        await Promise.allSettled([...executions.values()].map((execution) => execution.done));
      }
    },
  };
}
