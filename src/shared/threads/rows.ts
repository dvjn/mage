// A thread's transcript as the server sends it to one reader: its rows, each with its place, the
// last event that changed it, where it sits in the agent's turn and what this reader may do from
// it; the messages the agent has not taken in, the run under way, and a page of earlier rows.

import * as z from "zod";

import { askAnswersSchema } from "@/shared/ask.ts";
import { filePartSchema } from "@/shared/files.ts";
import { workSchema } from "@/shared/jobs.ts";
import { subagentSummarySchema } from "@/shared/subagents.ts";
import {
  deliverySchema,
  failureKindSchema,
  noticeKindSchema,
  noticePartsSchema,
  subagentTaskSchema,
  replyStatusSchema,
  senderSchema,
  toolRiskSchema,
  toolScopeSchema,
  usageSchema,
  noticeActorSchema,
} from "@/shared/threads/events.ts";
import { toolConnectionSchema } from "@/shared/tools.ts";

// How many rows a page of a thread holds.
export const ROWS_PAGE = 60;

const personSchema = z.object({
  kind: z.literal("user"),
  userId: z.string(),
  name: z.string().nullable(),
  former: z.boolean(),
});

// Where a row of the agent's sits in its turn: whether it follows another of the agent's rows, and
// the model the turn's reply was written with.
export const agentTurnSchema = z.object({
  continued: z.boolean(),
  model: z.string().nullable(),
});

// What the reader may do from a row in the thread's history: write a reply again, send their own
// message again changed, make a new current branch from it, fork a new thread from it, and ask a
// side question about it.
export const rowActionSchema = z.enum(["retry", "edit", "restore", "fork", "aside"]);

export type RowAction = z.infer<typeof rowActionSchema>;

// The versions of a row written again: which of them this is, and for each the branch that shows
// it.
export const rowVersionsSchema = z.object({
  at: z.number().int().nonnegative(),
  branches: z.array(z.string()).min(2),
});

export type RowVersions = z.infer<typeof rowVersionsSchema>;

// What every row has: its id, its place in the transcript, which never changes, the seq of the
// last event that changed it, and for the agent's rows that show, their turn; what the reader may
// do from it, and its versions where it was written again.
const rowFields = {
  id: z.string(),
  order: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative(),
  turn: agentTurnSchema.nullable(),
  can: z.array(rowActionSchema).optional(),
  versions: rowVersionsSchema.optional(),
};

// The command a message was sent as, as the person typed it: its name and what followed it.
const sentCommandSchema = z.object({ name: z.string(), args: z.string() });

// What the reader may do with an input still waiting for the agent: change its words, change how
// it is delivered, or take it back.
export const waitingActionSchema = z.enum(["edit", "mode", "remove"]);

export type WaitingAction = z.infer<typeof waitingActionSchema>;

// The mark of a row made for the agent that it has not taken in yet: for a person's message how it
// is to be delivered, and what the reader may still do with it. The row is otherwise as it will
// show once taken in.
export const waitingMarkSchema = z.object({
  mode: deliverySchema.optional(),
  can: z.array(waitingActionSchema),
});

const humanRowSchema = z.object({
  ...rowFields,
  kind: z.literal("human"),
  waiting: waitingMarkSchema.optional(),
  author: personSchema,
  postedAt: z.string(),
  text: z.string(),
  quiet: z.boolean(),
  // Written by a guest of the thread.
  guest: z.literal(true).optional(),
  command: sentCommandSchema.optional(),
  // The files it carries.
  files: z.array(filePartSchema).optional(),
});

const agentRowSchema = z.object({
  ...rowFields,
  kind: z.literal("agent"),
  runId: z.string(),
  model: z.string().nullable(),
  startedAt: z.string(),
  // Empty while it is being written; its pieces come live.
  text: z.string(),
  reasoning: z.string(),
  thoughtMs: z.number().nullable(),
  status: z.union([z.literal("streaming"), replyStatusSchema]),
  usage: usageSchema.nullable(),
  retried: z.boolean(),
  // The images the model gave back with it.
  files: z.array(filePartSchema).optional(),
});

// What the reader may do with a call that waits for a decision.
export const toolActionSchema = z.enum(["allow", "allow_for_now", "deny"]);

export type ToolAction = z.infer<typeof toolActionSchema>;

// Where a subagent call had its effect, as the reader may follow it: the task it gave a subagent it
// started, a message it sent, or the subagent's thread it stopped or archived; with whom that was,
// as they show, and the row there, where it is one.
export const callEffectSchema = z.object({
  kind: z.enum(["task", "message", "thread"]),
  threadId: z.string(),
  rowId: z.string().optional(),
  name: z.string(),
});

export type CallEffect = z.infer<typeof callEffectSchema>;

const callRowSchema = z.object({
  ...rowFields,
  kind: z.literal("tool"),
  runId: z.string(),
  messageId: z.string(),
  toolId: z.string(),
  // What the tool is called, and the toolset or MCP server it comes in, where it has one.
  title: z.string(),
  toolset: z.string().nullable(),
  // For a call that loads a skill, the skill's name; for one that starts a subagent, the name it was
  // given and the ref of the model it runs with.
  skill: z.string().optional(),
  subagentName: z.string().optional(),
  model: z.string().optional(),
  // The input in a few words, for a call whose tool says it better than its plain values do.
  summary: z.string().optional(),
  input: z.unknown(),
  // For a call that waits, the risk its tool's policy gives it now.
  risk: toolRiskSchema,
  requestedAt: z.string(),
  state: z.enum([
    "waiting",
    "ready",
    "denied",
    "completed",
    "failed",
    "stale",
    "cancelled",
    "skipped",
  ]),
  // For a waiting call, whether it waits for a person's decision or for answers to its questions.
  waitsFor: z.enum(["decision", "answer"]).optional(),
  decision: z
    .object({
      allow: z.boolean(),
      scope: toolScopeSchema,
      by: personSchema,
      seq: z.number().int().nonnegative(),
    })
    .nullable(),
  answers: askAnswersSchema.optional(),
  // A large result is not sent with the row: `large` names it, to be asked for, with its size in
  // characters of JSON.
  output: z
    .union([
      z.object({
        ok: z.literal(true),
        value: z.unknown(),
        large: z.object({ id: z.string(), size: z.number() }).optional(),
      }),
      z.object({ ok: z.literal(false), error: z.string() }),
    ])
    .nullable(),
  ms: z.number().nullable(),
  // The images it gave back.
  files: z.array(filePartSchema).optional(),
  ranAs: personSchema.optional(),
  standingOn: z.string().optional(),
  // For a call another made, as a script or a job's start, that call, and how deep the call sits
  // under the first that no other made.
  parent: z.object({ id: z.string(), title: z.string() }).optional(),
  depth: z.number().int().positive().optional(),
  // For a call that runs in the background, its card.
  work: workSchema.optional(),
  // Whether the reader may move the call, which is running or waits for approval, to the
  // background.
  canBackground: z.boolean().optional(),
  // For a call waiting for a decision, what the reader may decide; none while it waits on others.
  actions: z.array(toolActionSchema).optional(),
  // For a call waiting for answers, whether the reader may answer or skip them.
  canAnswer: z.boolean().optional(),
  // For a waiting call that would run with the reader's own credentials, their connection.
  connection: toolConnectionSchema.optional(),
  // For a waiting call that other agents' messages steered, everyone whose words steered it, and
  // the agents their words passed through on the way.
  influence: z.array(z.object({ name: z.string(), via: z.array(z.string()) })).optional(),
  // For a call that started a subagent, the subagent as it is now.
  subagent: subagentSummarySchema.optional(),
  // For a subagent call, where it had its effect, in the threads the reader may read.
  effects: z.array(callEffectSchema).optional(),
});

// A call that started a subagent also carries the subagent's call that waits for a decision or for
// answers, as the reader sees it in the subagent's thread, so they can decide on it from here.
const toolRowSchema = callRowSchema.extend({ subagentCall: callRowSchema.optional() });

// Whether the reader may try the run again, on the last row of one that failed or was stopped
// while nothing has run since.
const canRetry = z.boolean().optional();

const failureRowSchema = z.object({
  ...rowFields,
  kind: z.literal("failure"),
  runId: z.string(),
  error: z.string(),
  failure: failureKindSchema.optional(),
  connection: z.enum(["codex", "claude"]).optional(),
  detail: z.string().optional(),
  resetsAt: z.string().optional(),
  canRetry,
});

const stopRowSchema = z.object({
  ...rowFields,
  kind: z.literal("stop"),
  runId: z.string(),
  by: z.string().nullable(),
  canRetry,
});

// The thread compacted for the agent: by whom, null for the agent itself, the summary it reads from
// then on in place of what came before, the focus it was asked to keep, and about how many tokens
// it read before and after.
const compactionRowSchema = z.object({
  ...rowFields,
  kind: z.literal("compaction"),
  by: personSchema.nullable(),
  summary: z.string(),
  firstKeptSeq: z.number().int().nonnegative(),
  focus: z.string().optional(),
  tokensBefore: z.number().int().nonnegative(),
  tokensAfter: z.number().int().nonnegative().nullable(),
});

// The call another agent's message or a refusal came of, as the reader may follow it back: in a
// thread they may read, with what the call's tool is called and what the thread goes by.
const sentBySchema = z.object({
  threadId: z.string(),
  rowId: z.string(),
  title: z.string(),
  toolset: z.string().nullable(),
  thread: z.string(),
});

// A notice: what it tells and the agent whose thread it came from. A message from another
// agent, a subagent's or one from the agent that started this thread's subagent, says whom it went
// to, and the first of them is its task, with what the subagent was set to do beside it. Where the
// reader may read the thread it came from, it links back: to the call that made it, with what the
// call's tool is called and what the thread goes by, or to the row it came of.
const noticeRowSchema = z.object({
  ...rowFields,
  kind: z.literal("notice"),
  waiting: waitingMarkSchema.optional(),
  postedAt: z.string(),
  type: noticeKindSchema,
  from: senderSchema,
  // Who it is shown as coming from; older notices carry none.
  actor: noticeActorSchema.optional(),
  to: z.string().optional(),
  text: z.string(),
  task: subagentTaskSchema.optional(),
  source: z.object({ threadId: z.string(), rowId: z.string() }).optional(),
  sentBy: sentBySchema.optional(),
  // For a background call that ended, the call as the reader may read it where it was made.
  // Shown on its own, so it carries no place in this transcript.
  ran: callRowSchema.omit({ order: true, turn: true }).optional(),
  ...noticePartsSchema.shape,
});

// The thread's subagents sent each other as many messages as they may, linking to the call first
// refused where the reader may read its thread.
const limitRowSchema = z.object({
  ...rowFields,
  kind: z.literal("limit"),
  limit: z.number().int().positive(),
  sentBy: sentBySchema.optional(),
});

// Where a thread forked from another's conversation ends its copy, or starts from a summary of
// it: by whom, the thread and row it came from as that thread was titled, and whether the reader
// may follow it there.
const forkRowSchema = z.object({
  ...rowFields,
  kind: z.literal("fork"),
  by: personSchema.nullable(),
  postedAt: z.string(),
  from: z.object({ threadId: z.string(), rowId: z.string().optional(), title: z.string() }),
  summary: z.literal(true).optional(),
  linked: z.boolean(),
});

// Where a branch restored from the row before goes on: by whom and when, with the versions of what
// came after that row.
const restoreRowSchema = z.object({
  ...rowFields,
  kind: z.literal("restore"),
  by: personSchema.nullable(),
  postedAt: z.string(),
});

// An event this client does not know how to show.
const unknownRowSchema = z.object({ ...rowFields, kind: z.literal("unknown"), type: z.string() });

export const shownRowSchema = z.discriminatedUnion("kind", [
  humanRowSchema,
  agentRowSchema,
  toolRowSchema,
  failureRowSchema,
  stopRowSchema,
  compactionRowSchema,
  noticeRowSchema,
  limitRowSchema,
  forkRowSchema,
  restoreRowSchema,
  unknownRowSchema,
]);

export type ShownRow = z.infer<typeof shownRowSchema>;
export type HumanRow = z.infer<typeof humanRowSchema>;
export type AgentRow = z.infer<typeof agentRowSchema>;
export type ToolRow = z.infer<typeof toolRowSchema>;
export type FailureRow = z.infer<typeof failureRowSchema>;
export type CompactionRow = z.infer<typeof compactionRowSchema>;
export type NoticeRow = z.infer<typeof noticeRowSchema>;
export type LimitRow = z.infer<typeof limitRowSchema>;
export type ForkRow = z.infer<typeof forkRowSchema>;
export type RestoreRow = z.infer<typeof restoreRowSchema>;
export type AgentTurn = z.infer<typeof agentTurnSchema>;

// An input made for the agent that it has not taken in yet, whatever its kind: the row it will show
// as, marked as waiting.
export const waitingRowSchema = z.discriminatedUnion("kind", [humanRowSchema, noticeRowSchema]);

export type WaitingRow = z.infer<typeof waitingRowSchema>;

// The run under way: since when, whether it waits for answers to the agent's questions or for a
// decision on a call, whether it compacts the thread, and, while the server traces it, its span as
// a W3C traceparent.
export const shownRunSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  waiting: z.enum(["answer", "decision"]).nullable(),
  compacting: z.literal(true).optional(),
  trace: z.string().optional(),
});

export type ShownRun = z.infer<typeof shownRunSchema>;

// How full the model's context is, as the reader sees it: the tokens the last request took of the
// window of the model that took it, what is left and the share used, all four or none while the
// window is not known; how near the end that is; whether the last run failed for a request too long
// for the model; whether the reader may compact the thread now, and whether to offer it, from
// half used.
export const threadContextSchema = z.object({
  used: z.number().int().nonnegative().optional(),
  window: z.number().int().positive().optional(),
  free: z.number().int().nonnegative().optional(),
  percent: z.number().int().nonnegative().optional(),
  level: z.enum(["ok", "elevated", "warning", "critical"]),
  full: z.boolean(),
  compact: z.boolean(),
  offer: z.boolean(),
});

export type ThreadContext = z.infer<typeof threadContextSchema>;

// What the live stream sends as the thread's log grows, up to the event `seq`: the rows that
// changed, whole, and what waits for the agent and the run as they now are.
// Once another branch is current, the update starts it afresh: its rows are the branch's newest,
// in place of every row before, and `reset` says where earlier ones are read from.
// The calls that made calls among the rows given, at every level above them, where they are not
// among those rows themselves; sent apart, since they may come long before them.
export const callersSchema = z.array(toolRowSchema).optional();

export const rowsUpdateSchema = z.object({
  seq: z.number().int().nonnegative(),
  rows: z.array(shownRowSchema),
  callers: callersSchema,
  waiting: z.array(waitingRowSchema),
  run: shownRunSchema.nullable(),
  context: threadContextSchema.nullable(),
  reset: z
    .object({
      branch: z.object({ id: z.string(), current: z.boolean() }),
      before: z.number().int().nonnegative().nullable(),
    })
    .optional(),
});

export type RowsUpdate = z.infer<typeof rowsUpdateSchema>;

// What a page of earlier rows is asked for: the rows before a place, and at most how many, or as
// many as reach back to the row with the id `at`; of a branch other than the current one, named.
export const rowsQuerySchema = z.object({
  before: z.coerce.number().int().nonnegative(),
  limit: z.coerce.number().int().min(1).max(ROWS_PAGE).optional(),
  at: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  // The row the thread opened at, to count how many rows before the page are still new.
  unreadFrom: z.string().min(1).optional(),
});

// The rows before a place, and the place of the first of them, or null once they reach the start;
// how many rows before them are new to the reader, from the row `unreadFrom` names.
export const rowsPageSchema = z.object({
  rows: z.array(shownRowSchema),
  callers: callersSchema,
  before: z.number().int().nonnegative().nullable(),
  earlierUnread: z.number().int().nonnegative(),
});

export type RowsPage = z.infer<typeof rowsPageSchema>;
