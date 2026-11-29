// A thread's events as the API shows them: people's messages and the notices its agent is
// sent, when the agent took each one in, the agent's runs and the replies each run wrote, its tool
// calls, its compactions, where each of its branches starts, the conversation it was forked from,
// and the pieces of a reply in progress.

import * as z from "zod";

import { askAnswersSchema } from "@/shared/ask.ts";
import { filePartSchema } from "@/shared/files.ts";
import { memoryNoticeSchema } from "@/shared/memory.ts";
import { effortSchema } from "@/shared/threads/thread.ts";
import { usageSchema } from "@/shared/usage.ts";

export { usageSchema } from "@/shared/usage.ts";
export type { Usage } from "@/shared/usage.ts";

export const textPartSchema = z.object({ type: z.literal("text"), text: z.string() });

// What a model thought before it answered, or the provider's summary of it, and for how long. A
// provider that is sent its reasoning back signs each block, kept one part each: its exact text
// with the signature, or, for reasoning it withheld, its encrypted data with no text.
export const reasoningPartSchema = z.object({
  type: z.literal("reasoning"),
  text: z.string(),
  durationMs: z.number().int().nonnegative().optional(),
  signature: z.string().optional(),
  redacted: z.string().optional(),
});

export type ReasoningPart = z.infer<typeof reasoningPartSchema>;

// What a reply is made of: its thinking and text, then the images the model gave back, kept as
// files the thread holds.
export const replyPartSchema = z.discriminatedUnion("type", [
  textPartSchema,
  reasoningPartSchema,
  filePartSchema,
]);

export type ReplyPart = z.infer<typeof replyPartSchema>;

// A message starting with this is an aside between people: the agent sees it in later runs, but it
// never wakes the agent.
export const QUIET_PREFIX = "//";

// What a message posted while the agent is busy asks for: to steer the run under way at its next
// step boundary, to wait in the queue for the next run, or to stop the run and start the next one
// with it at once.
export const deliverySchema = z.enum(["steer", "queue", "interrupt"]);

export type Delivery = z.infer<typeof deliverySchema>;

// What a person's message is made of: its text, then the files it carries.
export const messagePartSchema = z.discriminatedUnion("type", [textPartSchema, filePartSchema]);

export type MessagePart = z.infer<typeof messagePartSchema>;

export const messageDataSchema = z.object({
  parts: z.array(messagePartSchema),
  // Starts with the quiet prefix.
  quiet: z.boolean(),
  // Messages from before there were deliveries steer.
  mode: deliverySchema.default("steer"),
  // Written by a guest of the thread rather than a member of its space.
  guest: z.boolean().optional(),
  // Sent as a command: its name and what followed it, and what the agent reads in its place.
  command: z.object({ name: z.string(), args: z.string(), text: z.string().optional() }).optional(),
});

export type MessageData = z.infer<typeof messageDataSchema>;

// Why a run follows an earlier one: someone interrupted it, input waited for it to end, it is tried
// again after the server stopped during it, or it writes a reply again in a branch of its own.
export const runReasonSchema = z.enum(["interrupt", "queued_input", "retry", "rewrite"]);

// How a branch came to be: a reply written again, a message edited, or restored from a row.
export const branchKindSchema = z.enum(["retry", "edit", "restore"]);

export type BranchKind = z.infer<typeof branchKindSchema>;

export type RunReason = z.infer<typeof runReasonSchema>;

// How a reply ended: in full, cut short by someone, or cut short by a failure.
export const replyStatusSchema = z.enum(["completed", "interrupted", "failed"]);

export type ReplyStatus = z.infer<typeof replyStatusSchema>;

// Why a run failed, sorted by what people can do about it: sign in to the provider again, wait for
// a limit to reset, pick another model, try again once the provider can be reached, or compact a
// thread too long for the model; or that no
// model was picked, the thread is gone, the model failed in a way that has no kind of its own, the
// server stopped while the agent replied, the input was given up on after the server stopped
// too many times, or the run used all the steps one run may take.
export const failureKindSchema = z.enum([
  "auth",
  "limit",
  "model",
  "network",
  "context",
  "no_model",
  "gone",
  "model_error",
  "interrupted",
  "gave_up",
  "step_limit",
]);

export type FailureKind = z.infer<typeof failureKindSchema>;

// What the thread and the model are both told when a run used all its steps.
export const STEP_LIMIT_SENTENCE = "The agent reached its step limit.";

// How much a tool call can do: run when everyone the agent read may run it, or ask a person who may
// every time. Reviews by someone outside the thread come later.
export const toolRiskSchema = z.enum(["normal", "ask", "review"]);

export type ToolRisk = z.infer<typeof toolRiskSchema>;

// Why a tool call did not run: someone denied it, the approval no longer held when it was to run,
// the run ended first, or someone skipped the questions it asked.
export const toolDenialSchema = z.enum(["denied", "stale", "cancelled", "skipped"]);

// An approval for this call alone, or for later calls of the tool in the thread until input that
// needs approval arrives.
export const toolScopeSchema = z.enum(["once", "for_now"]);

export type ToolScope = z.infer<typeof toolScopeSchema>;

// A person whose words steered an agent's message, and the agents those words came through on the
// way, nearest the person first; none when they wrote in the sending agent's own thread.
export const influencerSchema = z.object({
  userId: z.string(),
  name: z.string(),
  via: z.array(z.string()),
});

export type Influencer = z.infer<typeof influencerSchema>;

// The agent that sent a message: a subagent, by the name it was given, or the agent of the thread
// that started the subagents, named as that thread was.
export const senderSchema = z.object({
  threadId: z.string(),
  name: z.string(),
  main: z.boolean(),
});

export type Sender = z.infer<typeof senderSchema>;

// What a subagent was set to do when it was started, beside its task: its instructions, and for one
// started from a copy of its starter's conversation, the call that started it and the newest event
// of that conversation it was copied up to.
export const subagentTaskSchema = z.object({
  instructions: z.string().optional(),
  fork: z.object({ callId: z.string(), seq: z.number().int().nonnegative() }).optional(),
});

export type SubagentTask = z.infer<typeof subagentTaskSchema>;

// The tool call that made an event in another thread: the thread it was made in, and its id.
export const causeSchema = z.object({ threadId: z.string(), callId: z.string() });

export type Cause = z.infer<typeof causeSchema>;

// What a notice tells the agent it reaches: another agent's message; that a subagent ended
// a run without sending its starter anything, failed, or was stopped; or that the subagents a
// watch was set on went idle; that a call it started in the background ended; or that a person changed
// a task given to it; that a timer or schedule it set went off; or that a webhook it made was posted to; or, quietly, that a
// person or another agent changed something it owns or watches, or the thread's model or title;
// or, quietly as a thread starts, what its space's memory holds.
export const noticeKindSchema = z.enum([
  "message",
  "agent.ended",
  "agent.failed",
  "agent.stopped",
  "agent.idle",
  "call.ended",
  "task.changed",
  "schedule.fired",
  "webhook.received",
  "change",
  "memory",
  // The agent reads its space's tools and instructions again.
  "reload",
  // How full the model's context is, or a hint for a long run that fills it.
  "context",
]);

export type NoticeKind = z.infer<typeof noticeKindSchema>;

// What made a notice: the agent whose thread it came from, and the call or the row there it
// came of, where there is one.
export const noticeSourceSchema = senderSchema.extend({
  callId: z.string().optional(),
  // The other calls whose watch this notice answers, when watches fired as one.
  callIds: z.array(z.string()).optional(),
  rowId: z.string().optional(),
});

export type NoticeSource = z.infer<typeof noticeSourceSchema>;

// Who a notice is shown as coming from, in one standard form: a person who changed something,
// an agent that sent a message or report or made a change, or no one, for an outside or system
// event. Older notices carry none.
export const noticeActorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("person"),
    userId: z.string(),
    name: z.string(),
    handle: z.string().optional(),
  }),
  z.object({
    kind: z.literal("agent"),
    threadId: z.string(),
    name: z.string(),
    main: z.boolean(),
  }),
  z.object({
    kind: z.literal("source"),
    label: z.string(),
    type: z.enum(["webhook", "schedule", "wakeup", "job", "system"]),
  }),
]);

export type NoticeActor = z.infer<typeof noticeActorSchema>;

// What a notice about subagents tells, apart from its text, so it can be shown as parts:
// the subagents it is about, for an idle watch whether it waited for all of them, for a failure
// its error, and the last thing the subagent said, which the text leaves out.
export const changeSchema = z.object({
  subject: z.object({
    kind: z.enum(["task", "schedule", "webhook", "thread"]),
    name: z.string(),
  }),
  action: z.enum([
    "status",
    "rename",
    "assign",
    "add",
    "remove",
    "archive",
    "pause",
    "resume",
    "delete",
    "signature",
    "model",
  ]),
  // What it was and became: task statuses, names, or model ids; for a signature, "on" or "off".
  from: z.string().optional(),
  to: z.string().optional(),
});

export type Change = z.infer<typeof changeSchema>;

export const noticePartsSchema = z.object({
  // For a change, what was done to what, so its card can be told in parts; older ones have text only.
  change: changeSchema.optional(),
  // For a change, the tray's kind of what changed, so its row can open there.
  tray: z.enum(["tasks", "schedules", "webhooks"]).optional(),
  // For a schedule that fired, or a webhook that was posted to, its id, to list its history.
  scheduleId: z.string().optional(),
  webhookId: z.string().optional(),
  subagents: z.array(z.object({ threadId: z.string(), name: z.string() })).optional(),
  when: z.enum(["all_idle", "any_idle"]).optional(),
  error: z.string().optional(),
  last: z.string().optional(),
  // For a schedule that fired, when it goes off, in words.
  schedule: z.string().optional(),
  // For a webhook's post: what it said it was, its size in bytes before it was cut, and whether it
  // was signed.
  delivery: z
    .object({
      contentType: z.string().nullable(),
      bytes: z.number().int().nonnegative(),
      signed: z.boolean(),
    })
    .optional(),
  // For the space's memory, its entries by topic.
  memory: memoryNoticeSchema.optional(),
  // For the model's context: the share used it told of, or the hint it gave, and the tokens the
  // last request used of the window.
  context: z
    .object({
      level: z.union([z.literal(50), z.literal(75), z.literal(90)]).optional(),
      hint: z.enum(["checkpoint", "subagent"]).optional(),
      used: z.number().int().nonnegative(),
      window: z.number().int().positive(),
    })
    .optional(),
});

export type NoticeParts = z.infer<typeof noticePartsSchema>;

// The most characters of JSON a tool's result takes in the log; a larger one is kept apart from it.
export const LARGE_RESULT_CHARS = 16_000;

// How large a result kept apart from the log is, in characters of JSON.
export const largeResultSchema = z.object({ size: z.number().int().positive() });

// Each event type's data.
export const eventDataSchemas = {
  // A person's message.
  message: messageDataSchema,
  // The author changed a message the agent has not taken in yet.
  "message.changed": z.object({
    messageId: z.string(),
    parts: z.array(textPartSchema).optional(),
    mode: deliverySchema.optional(),
  }),
  // The author took back a message the agent has not taken in yet.
  "message.withdrawn": z.object({ messageId: z.string() }),
  // A message the agent had not taken in yet was dropped: its author can no longer post.
  "message.dropped": z.object({ messageId: z.string() }),
  // Something the thread's agent is told, with everyone whose words it carries, who count as
  // steering what the agent does with it. It waits like a person's message until the agent takes
  // it in. A message names whom it was sent to, and the first in a subagent's thread is its task.
  notice: z.object({
    kind: noticeKindSchema,
    source: noticeSourceSchema,
    actor: noticeActorSchema.optional(),
    text: z.string(),
    influence: z.array(influencerSchema),
    to: z.string().optional(),
    task: subagentTaskSchema.optional(),
    // False for one that does not start the agent: it is shown at once and the agent reads it at
    // its next model call, or its next run.
    wake: z.boolean().optional(),
    ...noticePartsSchema.shape,
  }),
  // The thread's subagents sent each other as many messages as they may; more are refused. With
  // the call first refused, in its subagent's thread.
  "subagent.limited": z.object({
    limit: z.number().int().positive(),
    call: causeSchema.optional(),
  }),
  // The agent took these messages in, in this order, during the run.
  "message.admitted": z.object({ runId: z.string(), messageIds: z.array(z.string()).min(1) }),
  // The agent began a reply with the model ref, asked to think at the effort; its place in the
  // thread is this event's seq.
  "message.started": z.object({
    messageId: z.string(),
    runId: z.string(),
    model: z.string().optional(),
    effort: effortSchema.optional(),
  }),
  // The reply begun as messageId ended with this content, and the tokens the model step that
  // wrote it used when it finished, with the context window of the model that took the step, where
  // known.
  "message.completed": z.object({
    messageId: z.string(),
    runId: z.string(),
    parts: z.array(replyPartSchema),
    status: replyStatusSchema,
    usage: usageSchema.optional(),
    contextWindow: z.number().int().positive().optional(),
  }),
  // Someone's message woke the agent.
  "run.created": z.object({
    runId: z.string(),
    reason: runReasonSchema.nullable(),
    continuesRunId: z.string().nullable(),
  }),
  "run.completed": z.object({ runId: z.string() }),
  // The agent named the thread after its first message, with the tokens that took.
  "thread.renamed": z.object({ title: z.string(), usage: usageSchema.optional() }),
  // The thread was compacted, by the person who asked or by the agent: from here the agent reads
  // the summary in place of the rows before the one at `firstKeptSeq`, then those from it on.
  // With the focus it was asked to keep, about how many tokens the agent read before and after,
  // and the tokens the summary took.
  "thread.compacted": z.object({
    summary: z.string(),
    firstKeptSeq: z.number().int().positive(),
    focus: z.string().optional(),
    tokensBefore: z.number().int().nonnegative(),
    tokensAfter: z.number().int().nonnegative().optional(),
    usage: usageSchema.optional(),
  }),
  // The agent reads, from the next model call on, the tools and instructions stored as `view`,
  // taken of `space` from the thread as it stood at seq `from`.
  "agent.viewed": z.object({
    view: z.string(),
    // "cold" is no longer taken; stored events still carry it.
    reason: z.enum(["start", "reload", "compaction", "cold", "move"]),
    space: z.string(),
    from: z.number().int().nonnegative(),
  }),
  // `error` is what the provider or system said, empty when it said nothing; `kind` is why, when
  // known; `connection` is the kind of connection the model is reached through, `detail` more from
  // the provider and `resetsAt` when a limit resets.
  "run.failed": z.object({
    runId: z.string(),
    error: z.string(),
    kind: failureKindSchema.optional(),
    connection: z.enum(["codex", "claude"]).optional(),
    detail: z.string().optional(),
    resetsAt: z.iso.datetime().optional(),
  }),
  // The actor stopped the run.
  "run.cancelled": z.object({ runId: z.string() }),
  // The first event of a branch: what made it and the row it writes again or was restored from.
  // Nothing runs in it from before, its open calls will not run, and of the messages waiting only
  // those in `keep` still wait; one restored from a row ends at that row.
  "branch.started": z.object({
    kind: branchKindSchema,
    rowId: z.string(),
    keep: z.array(z.string()).optional(),
  }),
  // The thread was started from another's conversation, copied up to the row there, or from a
  // summary of it; nothing runs or waits from before.
  "thread.forked": z.object({
    threadId: z.string(),
    rowId: z.string().optional(),
    title: z.string(),
    summary: z.boolean().optional(),
  }),
  // The agent asked to call a tool in the reply begun as messageId; `waits` when it needs a
  // person's approval first.
  "tool.requested": z.object({
    runId: z.string(),
    callId: z.string(),
    messageId: z.string(),
    toolId: z.string(),
    input: z.unknown(),
    // The input as the call runs, where it differs from what was asked for, as a script's code
    // read from its file; the model reads only what it asked for.
    resolved: z.unknown().optional(),
    risk: toolRiskSchema,
    waits: z.boolean(),
    // What the tool and its toolset were called when it was asked for, for a tool that was there.
    title: z.string().optional(),
    toolset: z.string().optional(),
    // A call the agent started in the background: it has no reply of its own and runs on after the
    // run that started it.
    background: z.literal(true).optional(),
    // The call that made it, as a script makes the calls it runs and a start makes a job. It has
    // no reply of its own, and the model never reads it.
    within: z.string().optional(),
  }),
  // The actor approved the call.
  "tool.approved": z.object({ runId: z.string(), callId: z.string(), scope: toolScopeSchema }),
  // The actor answered the questions the call asks; the first answer wins.
  "tool.answered": z.object({ runId: z.string(), callId: z.string(), answers: askAnswersSchema }),
  // The call will not run, and why.
  "tool.denied": z.object({ runId: z.string(), callId: z.string(), reason: toolDenialSchema }),
  // The call ran, with what it gave back or why it failed, in milliseconds; for a tool that runs
  // with each person's own login, whose it ran with; and for a call that ran on a standing
  // approval, the call that approval was given on. What it gave back is kept apart from the log
  // when it is large, under the event's id: the event then says `large`, with its size, in place
  // of the value.
  "tool.ran": z.object({
    runId: z.string(),
    callId: z.string(),
    ok: z.boolean(),
    value: z.unknown().optional(),
    large: largeResultSchema.optional(),
    error: z.string().optional(),
    ms: z.number().int().nonnegative(),
    ranAs: z.string().optional(),
    standingOn: z.string().optional(),
    // The images it gave back, kept as files the thread holds; they stay here when the value is
    // kept apart.
    files: z.array(filePartSchema).optional(),
  }),
  // The call went on in the background after it ran `ms` milliseconds in its run (0 for one that
  // waited); it keeps its id, and what settles it later settles the same call.
  "tool.moved": z.object({
    runId: z.string(),
    callId: z.string(),
    ms: z.number().int().nonnegative(),
  }),
};

export type EventDataMap = {
  [Type in keyof typeof eventDataSchemas]: z.infer<(typeof eventDataSchemas)[Type]>;
};

export type EventType = keyof EventDataMap;

// Who an event is from. `former` marks someone removed from the thread's org; `name` is null once
// the user is gone altogether, while `handle`, which tells the agent apart people of one name,
// stays.
export const actorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("user"),
    userId: z.string(),
    name: z.string().nullable(),
    handle: z.string().optional(),
    former: z.boolean(),
  }),
  z.object({ kind: z.literal("agent") }),
]);

export type ActorSummary = z.infer<typeof actorSchema>;

const eventFields = {
  id: z.string(),
  threadId: z.string(),
  seq: z.number().int().positive(),
  actor: actorSchema,
  createdAt: z.iso.datetime(),
};

function eventSchema<Type extends EventType>(type: Type) {
  return z.object({ ...eventFields, type: z.literal(type), data: eventDataSchemas[type] });
}

export const threadEventSchema = z.discriminatedUnion("type", [
  eventSchema("message"),
  eventSchema("message.changed"),
  eventSchema("message.withdrawn"),
  eventSchema("message.dropped"),
  eventSchema("notice"),
  eventSchema("subagent.limited"),
  eventSchema("message.admitted"),
  eventSchema("message.started"),
  eventSchema("message.completed"),
  eventSchema("run.created"),
  eventSchema("run.completed"),
  eventSchema("run.failed"),
  eventSchema("run.cancelled"),
  eventSchema("branch.started"),
  eventSchema("thread.forked"),
  eventSchema("thread.renamed"),
  eventSchema("thread.compacted"),
  eventSchema("agent.viewed"),
  eventSchema("tool.requested"),
  eventSchema("tool.approved"),
  eventSchema("tool.answered"),
  eventSchema("tool.denied"),
  eventSchema("tool.ran"),
  eventSchema("tool.moved"),
]);

export type ThreadEventSummary = z.infer<typeof threadEventSchema>;

// Any event, including types this client does not know yet.
export const anyThreadEventSchema = z.object({
  ...eventFields,
  type: z.string(),
  data: z.unknown(),
});

export type AnyThreadEvent = z.infer<typeof anyThreadEventSchema>;

// Pieces of an agent reply in progress: `texts[0]` is its piece number `index`, the rest follow,
// all of its answer or, with `part`, all of its reasoning.
export const deltaBatchSchema = z.object({
  messageId: z.string(),
  index: z.number().int().nonnegative(),
  texts: z.array(z.string()),
  part: z.literal("reasoning").optional(),
});

export type DeltaBatch = z.infer<typeof deltaBatchSchema>;

// How far a running call has come, as its tool reports it: a count, of a total where it knows one,
// and what it is doing in words.
export const liveProgressSchema = z.object({
  progress: z.number(),
  total: z.number().optional(),
  message: z.string().optional(),
});

export type LiveProgress = z.infer<typeof liveProgressSchema>;

// A piece of what a running call prints: `text` starts at character `offset` of everything the call
// has printed, of which the server keeps what follows character `from`; above zero, earlier output
// was trimmed. With the call's progress as it now is.
export const liveChunkSchema = z.object({
  callId: z.string(),
  offset: z.number().int().nonnegative(),
  text: z.string(),
  from: z.number().int().nonnegative(),
  progress: liveProgressSchema.optional(),
});

export type LiveChunk = z.infer<typeof liveChunkSchema>;

// The files an event names: a person's message's, a reply's or a call's result's.
export function fileIdsOf(event: { type: string; data: unknown }): string[] {
  const data = event.data as {
    parts?: readonly { type: string; fileId?: string }[];
    files?: readonly { fileId: string }[];
  };
  switch (event.type) {
    case "message":
    case "message.completed":
      return (data.parts ?? []).flatMap((part) =>
        part.type === "file" && part.fileId ? [part.fileId] : [],
      );
    case "tool.ran":
      return (data.files ?? []).map((file) => file.fileId);
    default:
      return [];
  }
}
