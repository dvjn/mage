// A thread as each reader sees it: the thread itself, what they may do in it, the defaults it
// follows and the models it names and replies with; its transcript's rows, a page at a time from
// the newest, reaching back to the first they had not seen, with what they may do from each, what
// waits for the agent and the run under way; and, followed, the rows each new event changes, with
// the pieces of replies in progress and of running calls' output, the tray and the task list. A
// subagent's thread is read like any other, though nothing in it is ever new to anyone; the lines
// for starting each subagent show where it stands now, with the call it waits on as the reader
// would see it in the subagent's thread. Each subagent call links to where it had its effect, and
// each message another agent sent links back to the call that sent it, in the threads the reader
// may read. Each row written again shows its versions.

import type { Subagents } from "@/server/subagents/subagents.ts";
import { influenceParts } from "@/server/policy/influence/index.ts";
import { canUse } from "@/server/policy/rules/index.ts";
import type { Queue, QueuedInput } from "@/server/queue/queue.ts";
import {
  type CallPresentation,
  type CallStates,
  type Tools,
  toolsShown,
  type CapabilitiesLoader,
  type Scope,
} from "@/server/capabilities/tools/index.ts";

import type { Signals, ThreadHint } from "@/server/platform/sync/signals.ts";
import {
  defaultsOf,
  type Models,
  replyFrom,
  replyTakesImages,
} from "@/server/capabilities/models/index.ts";
import type { Principal } from "@/server/platform/identity.ts";
import { agentNameFrom, type Space } from "@/server/tenancy/spaces/index.ts";
import type {
  Access,
  Reader as AccessReader,
  ThreadAccess,
  ThreadScope,
} from "@/server/policy/access/index.ts";
import { DEFAULT_AGENT_NAME } from "@/shared/orgs.ts";
import { ServiceError } from "@/server/platform/kernel/errors.ts";
import type { ThreadCan, ThreadDetail, ThreadHead } from "@/shared/threads/detail.ts";
import type { SubagentSummary } from "@/shared/subagents.ts";
import type { WaitingCall, WaitingLoaded } from "@/server/calls/calls.ts";
import type { ListLoaded, Tasks } from "@/server/tasks/tasks.ts";
import type { Live } from "@/server/calls/live.ts";
import { type ActivityList } from "@/shared/jobs.ts";
import type { TaskList } from "@/shared/tasks.ts";
import { type DeltaBatch, type LiveChunk } from "@/shared/threads/events.ts";
import {
  ROWS_PAGE,
  type RowsPage,
  type RowsUpdate,
  type RowVersions,
  type ShownRow,
  type ShownRun,
  type ToolRow,
  type WaitingAction,
  type WaitingRow,
} from "@/shared/threads/rows.ts";
import { UNTITLED } from "@/shared/threads/thread.ts";
import type {
  LimitRow,
  PendingMessage,
  NoticeMessage,
  NoticeRow,
  SentCommand,
  ToolRow as TranscriptToolRow,
  Transcript,
  TranscriptFold,
  TranscriptRow,
} from "@/shared/transcript.ts";

import type { BranchHistory, Branches } from "@/server/threads/branches.ts";
import type { DeltaStore, Thread, ThreadStore } from "@/server/journal/thread/index.ts";
import { rowActions, type Transcripts } from "@/server/journal/transcripts/index.ts";
import { anythingToCompact } from "@/server/execution/compaction.ts";
import { shownContext } from "@/server/execution/context-advisor.ts";

import type { Needs } from "./needs.ts";
import type { Follows } from "./follows.ts";
import type { Reads } from "./reads.ts";
import type { Activity, Started, TrayGiven } from "./activity.ts";
import { threadSummary } from "@/server/threads/threads.ts";

// How long a stream gathers the hints and changes of one burst before it tells the reader of them.
const GATHER_MS = 15;

export interface ThreadViewsOptions {
  access: Pick<ThreadAccess, "can" | "canRead" | "of" | "require" | "reader">;
  threads: ThreadStore;
  deltas: Pick<DeltaStore, "inThread" | "from">;
  models: Pick<Models, "modelLabels">;
  // What the agent can use in a thread, as one reader before it sees it.
  capabilities: Pick<CapabilitiesLoader, "of">;
  signals: Signals;
  // What waits for the thread's agent.
  queue: Pick<Queue, "waiting">;
  // Threads' transcripts, shared with the agent so a thread's fold is kept once.
  transcripts: Transcripts;
  // The thread's branches: what the reader may do from its rows, and their versions.
  branches: Pick<Branches, "branchIn" | "historyOf" | "versionsIn">;
  // Whether the thread is a retired subagent's, which nobody posts in.
  retired: (thread: Thread) => Promise<boolean>;
  needs: Pick<Needs, "of" | "waitsFor" | "load">;
  reads: Pick<Reads, "seen">;
  follows: Pick<Follows, "of">;
  activity: Pick<Activity, "of">;
  // The traceparent of a run's span while it runs, which its readers' traces link to; none while
  // tracing is off.
  runTrace?: (runId: string) => string | undefined;
  // The agent's tools, for each reader's level for them.
  tools: Pick<Tools, "movable" | "connectionFor" | "namesIn" | "present" | "callStatesFor">;
  // The subagents threads' agents start, when given.
  subagents?: Pick<Subagents, "find" | "summaryOf" | "ofParents">;
  // The thread's task list, when given.
  tasks?: Pick<Tasks, "listIn" | "ownerOf" | "loadList">;
  // What the thread's running calls have printed so far, when kept.
  live?: Pick<Live, "inThread" | "tail">;
  // Whether files can be attached to posts at all.
  attaching?: boolean;
}

export type ThreadViews = ReturnType<typeof createThreadViews>;

// What a thread's follower is told: the rows the log's new events changed, with the waiting
// messages and the run as they now are; the pieces of a reply in progress and of a running call's
// output; and the thread itself once it is renamed, moved or set to another model.
export type ThreadFollowItem =
  | { kind: "rows"; update: RowsUpdate }
  | { kind: "delta"; delta: DeltaBatch }
  | { kind: "live"; live: LiveChunk }
  | { kind: "thread"; head: ThreadHead }
  | { kind: "tasks"; list: TaskList }
  | { kind: "activity"; list: ActivityList };

// Who reads a thread and what they may do in it, for the parts of its rows that are theirs, built
// once per request or delivery from what the access rule read of them.
interface Page {
  principal: AccessReader["principal"];
  // What the access rule read of them before the thread.
  read: AccessReader;
  userId: string;
  thread: Thread;
  space: Space | null;
  can: ThreadCan;
  // What the agent of the thread's space goes by.
  agentName: string;
  // What each tool call is called where it shows.
  names: ReturnType<Tools["namesIn"]>;
  // The calls' states as the reader sees them, the space's tools read once for every page of the
  // request.
  states: CallStates;
  // What each call of the branch shows the reader beyond its row, read once for them all.
  present(row: TranscriptToolRow): Promise<CallPresentation>;
  // The thread's calls that wait for a person, by id, with whether the reader may act on each.
  waitingCalls(): Promise<Map<string, WaitingCall>>;
  // Other threads' transcripts read for this reader's rows, each read once.
  folds: Map<string, TranscriptFold>;
  // Another thread when the reader may read it, else null; each read once for the page.
  readable: (threadId: string) => Promise<Thread | null>;
  // What the thread's own agent goes by: its subagent's label, or the agent's name; read once.
  ownName(): Promise<string>;
  // The branch read, what they may do from its rows and which of them have versions.
  history: BranchHistory;
  // What waits for the thread's agent on its current branch, read once when first asked.
  waiting(): Promise<QueuedInput[]>;
}

// What every follower of a thread here reads alike for one burst of changes, each part read once
// when first asked: what waits for its agent, the versions among its rows, its subagents, what of
// its calls waits for a person, its task list's owner and what the list is for everyone. A moment
// begins after the change that marked the burst was heard, so it is as new as a read of the
// follower's own would be; each follower's access is read on its own all the same.
interface Moment {
  // The thread's newest event as read by the follower that began it: it serves followers told of
  // none newer.
  stamp: number;
  waiting?: Promise<QueuedInput[]>;
  // By the rows of the transcript they are among, as each fold read gives them.
  versions: WeakMap<readonly TranscriptRow[], Promise<Map<string, RowVersions>>>;
  subagents?: Promise<readonly Started[] | undefined>;
  calls?: Promise<WaitingLoaded>;
  owner?: Promise<string>;
  tasks?: Promise<ListLoaded>;
  // The read, kept with the moment, which a failed read leaves for the next burst to begin anew.
  keep<T>(read: Promise<T>): Promise<T>;
}

// The parts of a row that are the reader's, which can change while the row itself does not.
function readerPartsOf(row: ShownRow) {
  if (row.kind === "tool") {
    return JSON.stringify([
      row.risk,
      row.actions,
      row.canAnswer,
      row.canBackground,
      row.work,
      row.connection,
      row.influence,
      row.subagent,
      row.subagentCall,
    ]);
  }
  if (row.kind === "failure" || row.kind === "stop") return JSON.stringify([row.canRetry]);
  return "";
}

// A command as its message shows it: what the person typed, without what the agent reads for it.
function shownCommand(command: SentCommand | undefined) {
  return command && { command: { name: command.name, args: command.args } };
}

// The tool rows among the rows.
function toolRowsOf(rows: readonly TranscriptRow[]) {
  return rows.filter((row): row is TranscriptToolRow => row.kind === "tool");
}

// The rows whose reader's parts can change while they do not: the calls waiting for a decision or
// for answers, those whose presentation may change with no new event, and a last row from which
// a failed or stopped run is tried again.
async function liveIndexes({ rows }: Transcript, reader: Page) {
  const live = new Set<number>();
  for (const [index, row] of rows.entries()) {
    if (row.kind !== "tool") continue;
    if (row.state === "waiting") live.add(index);
    else if ((await reader.present(row)).live) live.add(index);
  }
  const last = rows.at(-1);
  if (last?.kind === "failure" || last?.kind === "stop") live.add(rows.length - 1);
  return live;
}

// The run under way, whether it waits for answers to the agent's questions or for a decision, and
// its trace while it is traced.
async function shownRun(
  { run }: Transcript,
  threadId: string,
  traceOf: (runId: string) => string | undefined,
  waitsFor: (threadId: string, callId: string) => Promise<"decision" | "answer" | null>,
): Promise<ShownRun | null> {
  if (!run) return null;
  const waiting = run.waitingOn ? ((await waitsFor(threadId, run.waitingOn)) ?? "decision") : null;
  const trace = traceOf(run.id);
  return {
    id: run.id,
    createdAt: run.createdAt,
    waiting,
    ...(run.compacting && { compacting: true as const }),
    ...(trace && { trace }),
  };
}

// How full the model's context is, for a reader who may post in the thread or not.
function contextFor(transcript: Transcript, canPost: boolean) {
  return shownContext(transcript.context, canPost, anythingToCompact(transcript.rows));
}

// How many rows beyond the newest page a first read reaches back for what the reader has not seen:
// one page, so opening a thread costs at most about twice a plain open, and the rest is asked for.
const UNREAD_REACH = ROWS_PAGE;

// Where the newest page of rows starts: ROWS_PAGE rows back, or at `from` where that is earlier but
// no more than UNREAD_REACH further, and at the last message where that is earlier still, which
// `/btw`, retry and fork act on past a long run of tool calls.
function pageStart({ rows }: Transcript, from: number) {
  const lastMessage = rows.findLastIndex(
    (row) => row.kind === "human" || (row.kind === "agent" && row.status !== "streaming"),
  );
  const newest = Math.max(0, rows.length - ROWS_PAGE);
  return Math.min(
    newest,
    Math.max(from, newest - UNREAD_REACH),
    lastMessage === -1 ? rows.length : lastMessage,
  );
}

// Whether a row is new to a reader: not seen up to `seen`, not their own, not a reply still being
// written.
function isUnread(row: Transcript["rows"][number], seen: number, userId: string) {
  return (
    row.seq > seen &&
    !(row.kind === "human" && row.author.userId === userId) &&
    !(row.kind === "agent" && row.status === "streaming")
  );
}

// The index of the first row the reader had not seen up to `seen` that is new to them; -1 when
// there is none.
function newFromOf({ rows }: Transcript, seen: number, userId: string) {
  return rows.findIndex((row) => isUnread(row, seen, userId));
}

// How many rows before the place `end` are new to the reader, from the row at `from` on.
function unreadBefore({ rows }: Transcript, from: number, end: number, userId: string) {
  if (from < 0 || from >= end) return 0;
  const seen = rows[from]!.seq - 1;
  return rows.slice(from, end).filter((row) => isUnread(row, seen, userId)).length;
}

// What the person may do in the thread, from their scope: with whether the thread is a retired
// subagent's, which nobody posts in, whether files can be attached to posts at all, and whether the
// model that replies takes images when known, which attaching then follows.
export function canIn(
  scope: ThreadScope,
  facts: { retired: boolean; attaching: boolean; images?: boolean },
): ThreadCan {
  const { thread, space } = scope;
  const post = scope.can("post") && !facts.retired;
  const stored = post && facts.attaching;
  return {
    post,
    attach: stored && facts.images !== false,
    ...(stored && facts.images === false && { attachOff: "model" as const }),
    arrange: scope.can("arrange"),
    share: scope.can("share"),
    move: scope.can("move"),
    delete: scope.can("delete"),
    // Anyone who reads a thread may follow it, outside an archived space, and stop following it;
    // a subagent's goes by the thread that started it.
    follow: !thread.rootThreadId && !space?.archived,
    unfollow: !thread.rootThreadId,
  };
}

// What the head of a thread shows beyond its scope and what the agent can use there, as read for
// it by `loadHead`.
export interface HeadFacts {
  // For a subagent's thread, the subagent as it is now, and the title of the thread that started
  // it when that is still there.
  subagent: { summary: SubagentSummary; parentTitle: string | null } | null;
  // Whether the reader follows the thread.
  following: boolean;
  // Whether the thread is a retired subagent's; asked only of a reader who may post.
  retired: boolean;
}

// The thread as the reader sees it, without its rows: what they may do in it, the defaults it
// follows, and the model it names and the one that replies, which differ while the one it names
// is turned off; all from their scope, what the agent can use in the thread, and the facts
// `loadHead` read. The thread's own org decides, whoever reads it.
export function headOf(
  scope: Scope & { via: Access },
  facts: HeadFacts & { attaching: boolean },
): ThreadHead {
  const { thread, space, settings, capabilities, via } = scope;
  const loaded = space && settings && capabilities;
  const defaults = loaded ? defaultsOf(space, settings) : { model: null, effort: null };
  // The default that replies, with its effort.
  const following = loaded
    ? replyFrom(space, { model: null, effort: null }, settings, capabilities.models)
    : null;
  const used = following?.used ? { used: following.used, effort: following.effort } : null;
  const model = loaded
    ? replyFrom(
        space,
        { model: thread.model, effort: thread.effort },
        settings,
        capabilities.models,
      )
    : null;
  const shown = loaded ? toolsShown(capabilities.tools, capabilities.person, canUse) : null;
  const { subagent } = facts;
  const parentId = thread.parentThreadId;
  return {
    ...(subagent &&
      parentId && {
        subagent: {
          ...subagent.summary,
          parent: { id: parentId, title: subagent.parentTitle ?? UNTITLED },
          canUnarchive: subagent.summary.state === "archived" && scope.can("post"),
        },
      }),
    agentName: space && settings ? agentNameFrom(space, settings) : DEFAULT_AGENT_NAME,
    thread: threadSummary(thread),
    access: via,
    archived: !!space?.archived,
    can: canIn(scope, {
      retired: facts.retired,
      attaching: facts.attaching,
      images: replyTakesImages(model),
    }),
    following: facts.following,
    levels: shown?.levels ?? {},
    tools: shown?.definitions ?? [],
    defaults: { ...defaults, used: used && { ...used.used, effort: used.effort } },
    model,
  };
}

// A read of one reply's pieces from piece `from` on, begun once `upto` pieces were known stored.
interface PieceRead {
  from: number;
  upto: number;
  batches: Promise<DeltaBatch[]>;
}

export function createThreadViews(options: ThreadViewsOptions) {
  const {
    access,
    threads,
    deltas,
    models,
    signals,
    queue,
    transcripts,
    branches,
    retired,
    needs,
    reads,
    follows,
    activity,
    tools,
    subagents,
    tasks,
    live: printed,
    attaching = false,
  } = options;
  const runTrace = options.runTrace ?? (() => undefined);
  const callWaitsFor = needs.waitsFor;
  // What the streams open on each thread here read alike: the reads of reply pieces, by reply, one
  // of which serves every stream whose cursor it starts at or before and that was told of no more
  // pieces than it read, each taking its own pieces from it; and the moment of the burst under
  // way. Kept while a stream follows the thread.
  interface Followed {
    streams: number;
    reads: Map<string, PieceRead>;
    moment: Moment | null;
    stop: () => void;
  }
  const followedThreads = new Map<string, Followed>();
  function followThread(threadId: string) {
    let followed = followedThreads.get(threadId);
    if (!followed) {
      const entry: Followed = { streams: 0, reads: new Map(), moment: null, stop: () => {} };
      // Whatever a change may touch is read afresh after it: any thread's change but someone's
      // seen marks, as a subagent's or a list owner's, and a gap in what this instance heard; and,
      // as each stream hears of them, the thread's events. A burst is told after the changes that
      // mark it, so its moment is begun after them.
      const forget = () => {
        entry.moment = null;
      };
      const stops = [
        signals.onChanged((change) => {
          if (!change.read) forget();
        }),
        signals.onGap(forget),
      ];
      entry.stop = () => {
        for (const stop of stops) stop();
      };
      followedThreads.set(threadId, entry);
      followed = entry;
    }
    const held = followed;
    held.streams += 1;
    const piecesOf = async (messageId: string, from: number, upto: number) => {
      const known = held.reads.get(messageId);
      if (known && known.from <= from && known.upto >= upto) return known.batches;
      const read: PieceRead = { from, upto, batches: deltas.from(messageId, from) };
      held.reads.set(messageId, read);
      // A read that failed serves no one after.
      read.batches.catch(() => {
        if (held.reads.get(messageId) === read) held.reads.delete(messageId);
      });
      return read.batches;
    };
    // The moment of the burst under way for a follower told of the thread up to `stamp`.
    const momentAt = (stamp: number): Moment => {
      const now = held.moment;
      if (now && now.stamp >= stamp) return now;
      const moment: Moment = {
        stamp,
        versions: new WeakMap(),
        keep: (read) => {
          read.catch(() => {
            if (held.moment === moment) held.moment = null;
          });
          return read;
        },
      };
      held.moment = moment;
      return moment;
    };
    const unfollow = () => {
      held.streams -= 1;
      if (held.streams > 0) return;
      held.stop();
      if (followedThreads.get(threadId) === held) followedThreads.delete(threadId);
    };
    // A new event of the thread, which a moment begun before it may lack.
    const forget = () => {
      held.moment = null;
    };
    return { piecesOf, momentAt, forget, unfollow };
  }

  // Whether the principal may still read the thread, from what was read of them for this page.
  async function readableThread(
    principal: AccessReader["principal"],
    id: string,
    read?: AccessReader,
  ) {
    const thread = await threads.find(id);
    return thread && (await access.canRead(principal, thread, read)) ? thread : null;
  }

  // The versions among the rows of the thread's branch, read once for the moment.
  function versionsAt(
    moment: Moment,
    thread: Thread,
    branchId: string,
    rows: readonly TranscriptRow[],
  ) {
    let read = moment.versions.get(rows);
    if (!read) {
      read = moment.keep(
        branches.versionsIn(thread, branchId, rows).then(({ versions }) => versions),
      );
      moment.versions.set(rows, read);
    }
    return read;
  }

  // The reader of the branch, the thread's current one when none is named, whose rows are given;
  // from what was read of them before the thread when given, which is then read no more.
  async function pageOf(
    principal: AccessReader["principal"],
    thread: Thread,
    branchId = thread.currentBranchId,
    rows?: readonly TranscriptRow[],
    given?: AccessReader,
    // The page of the same request this one is read for, whose reads it shares.
    within?: Page,
    // The calls' states as the request reads them, when it read some already.
    known?: CallStates,
    // What the followers of the thread read alike for the burst, when read for one.
    moment?: Moment,
  ): Promise<Page> {
    const read = given ?? (await access.reader(principal, thread));
    const { space } = read;
    // Read for the thread as given, which may be newer than the one the scope was read with.
    const can = canIn(
      { ...read, thread },
      { retired: read.can("post") && (await retired(thread)), attaching },
    );
    const viewed = rows ?? (await transcripts.of(thread, branchId)).transcript().rows;
    let waiting: Promise<QueuedInput[]> | undefined;
    let presented: Promise<(row: TranscriptToolRow) => CallPresentation> | undefined;
    let waitingCalls: Promise<Map<string, WaitingCall>> | undefined;
    const readables = new Map<string, Promise<Thread | null>>();
    const states = within?.states ?? known ?? tools.callStatesFor(read);
    const sameSpace = !!within && within.space?.id === space?.id;
    let ownName: Promise<string> | undefined;
    const agentName =
      space && read.settings ? agentNameFrom(space, read.settings) : DEFAULT_AGENT_NAME;
    return {
      principal,
      read,
      userId: principal.userId,
      thread,
      space,
      can,
      agentName,
      names: sameSpace ? within!.names : tools.namesIn(space),
      states,
      present: async (row) =>
        (presented ??= tools.present(read, toolRowsOf(viewed))).then((present) => present(row)),
      waitingCalls: async () =>
        (waitingCalls ??= (async () =>
          new Map(
            (
              (
                await needs.of(
                  { userId: principal.userId, states },
                  [thread.id],
                  moment && (await (moment.calls ??= moment.keep(needs.load([thread.id])))),
                )
              ).get(thread.id) ?? []
            ).map((one) => [one.call.id, one]),
          ))()),
      folds: new Map(),
      readable:
        within?.readable ??
        (async (id) => {
          const known = readables.get(id) ?? readableThread(principal, id, read);
          readables.set(id, known);
          return known;
        }),
      ownName: async () =>
        (ownName ??= (async () => (await subagents?.find(thread.id))?.name ?? agentName)()),
      history: await branches.historyOf(
        principal,
        thread,
        read,
        can,
        branchId,
        viewed,
        moment && (await versionsAt(moment, thread, branchId, viewed)),
      ),
      waiting: () =>
        (waiting ??= moment
          ? (moment.waiting ??= moment.keep(queue.waiting(thread.id)))
          : queue.waiting(thread.id)),
    };
  }

  // The calls that made a call waiting for a person, read once for each transcript.
  const waitingUnder = new WeakMap<Transcript, Set<string>>();
  function callersWaiting(transcript: Transcript) {
    let found = waitingUnder.get(transcript);
    if (!found) {
      found = new Set(
        transcript.rows.flatMap((row) =>
          row.kind === "tool" && row.within && row.state === "waiting" ? [row.within] : [],
        ),
      );
      waitingUnder.set(transcript, found);
    }
    return found;
  }

  // The call that made a call, as its row names it, and how deep the call sits under the first
  // call no other made; read from the rows held, the parent of one past them being unknown.
  function callerOf(fold: TranscriptFold, transcript: Transcript, parentId: string) {
    const at = (id: string) => {
      const row = transcript.rows[fold.indexOf(id)];
      return row?.kind === "tool" ? row : null;
    };
    const caller = at(parentId);
    let depth = 1;
    const seen = new Set([parentId]);
    for (let up = caller?.within; up && !seen.has(up); up = at(up)?.within) {
      seen.add(up);
      depth += 1;
    }
    return { call: { id: parentId, title: caller?.title ?? caller?.toolId ?? "" }, depth };
  }

  // The row at `index` as the reader sees it: with its place, the last event that changed it, its
  // turn, for a call what its tool is called, and what they may do from it. A call waiting for a decision says what they may decide,
  // none while it waits on others, under the risk its tool's policy gives it now, with their own
  // connection for a call that would run with it, and nobody else's; one waiting for answers, whether
  // they may give them; and the last row of a run that failed or was stopped, whether they may try
  // it again, which they may while nothing else runs or waits to.
  async function shownRow(
    fold: TranscriptFold,
    transcript: Transcript,
    index: number,
    reader: Page,
  ): Promise<ShownRow> {
    const row = transcript.rows[index]!;
    const actions = rowActions(transcript.rows, index, reader.history.abilities);
    const versions = reader.history.versions.get(row.id);
    const place = {
      order: index,
      seq: fold.changedAt(index),
      turn: fold.turnAt(index),
      ...(actions.length > 0 && { can: actions }),
      ...(versions && { versions }),
    };
    const { space, userId } = reader;
    const current = reader.history.abilities.current;
    if (row.kind === "fork") {
      return { ...row, ...place, linked: !!(await reader.readable(row.from.threadId)) };
    }
    if (row.kind === "tool") {
      const shownBy = await reader.present(row);
      const { subagent } = shownBy;
      const subagentCall = subagent?.needs && (await subagentWaitsOn(subagent.threadId, reader));
      const effects = shownBy.effects ?? [];
      // A call its run is running, or that waits for a decision in it, may move to the background,
      // for whoever can post here.
      // A call paused at one it made that waits for a person waits as that one does, and stays
      // where it is until that is decided.
      const paused = row.state === "ready" && callersWaiting(transcript).has(row.id);
      const running = row.state === "ready";
      const waitingInRun = row.state === "waiting";
      const movable =
        (running || waitingInRun) &&
        !paused &&
        !row.background &&
        !row.within &&
        transcript.run?.id === row.runId &&
        reader.can.post &&
        !!space &&
        (await tools.movable(row, space, await reader.states.toolsOf(space)));
      const state = row.state === "waiting" ? (await reader.waitingCalls()).get(row.id) : null;
      const {
        background: _flag,
        waits: _waits,
        moved: _moved,
        asked: _asked,
        within,
        ...plain
      } = row;
      const parent = within ? callerOf(fold, transcript, within) : null;
      const call = {
        ...plain,
        ...(paused && { state: "waiting" as const, waitsFor: "decision" as const }),
        ...(parent && { parent: parent.call, depth: parent.depth }),
        ...(row.state === "waiting" && { waitsFor: state?.waitsFor ?? ("decision" as const) }),
        ...place,
        ...(await reader.names(row)),
        ...shownBy.names,
        ...(movable && { canBackground: true }),
        // The call's card, where it runs in the background or set a timer, schedule or webhook.
        ...(shownBy.work && { work: shownBy.work }),
        ...(subagent && { subagent }),
        ...(subagentCall && { subagentCall }),
        ...(effects.length > 0 && { effects }),
      };
      if (!state || !space || !current) return call;
      const may = state.canAct;
      // Where other agents' messages steered the call, whose words they carried.
      const influence =
        transcript.rows.some((other) => other.kind === "notice") &&
        influenceParts(transcript.rows, await reader.ownName(), reader.agentName);
      const waiting = { ...call, ...(influence && { influence }) };
      if (state.waitsFor === "answer") return { ...waiting, canAnswer: may };
      const { risk } = state;
      const connection = await tools.connectionFor(
        space,
        row.toolId,
        userId,
        row.input,
        await reader.states.toolsOf(space),
      );
      const forNow = risk === "normal" ? (["allow_for_now"] as const) : [];
      return {
        ...waiting,
        risk,
        actions: may ? ["allow", ...forNow, "deny"] : [],
        ...(connection && { connection }),
      };
    }
    if (row.kind === "failure" || row.kind === "stop") {
      const last = index === transcript.rows.length - 1;
      const idle =
        !transcript.run && !(await reader.waiting()).some((input) => input.kind === "message");
      return { ...row, ...place, canRetry: current && last && idle && reader.can.post };
    }
    if (row.kind === "human") {
      const { command, ...message } = row;
      return { ...message, ...place, ...shownCommand(command) };
    }
    if (row.kind === "notice") return shownNotice(row, reader, place);
    if (row.kind === "limit") {
      const { call: _call, ...limit } = row;
      const sentBy = await sentByOf(row, reader);
      return { ...limit, ...place, ...(sentBy && { sentBy }) };
    }
    // The signed reasoning is for the model alone.
    if (row.kind === "agent") {
      const { signed: _signed, ...reply } = row;
      return { ...reply, ...place };
    }
    return { ...row, ...place };
  }

  // The calls that made calls among the rows at the indexes, at every level above them, where
  // they are not among those rows, as the reader sees them: a page's rows nest under them however
  // far back they are, without the rows between.
  async function callersOf(
    fold: TranscriptFold,
    transcript: Transcript,
    indexes: readonly number[],
    reader: Page,
  ) {
    const given = new Set(indexes);
    const found = new Set<number>();
    for (const index of indexes) {
      let here = index;
      let row = transcript.rows[here];
      // A caller always comes before the calls it made.
      while (row?.kind === "tool" && row.within) {
        const at = fold.indexOf(row.within);
        if (at === -1 || at >= here || found.has(at)) break;
        if (!given.has(at)) found.add(at);
        here = at;
        row = transcript.rows[at];
      }
    }
    const callers: ToolRow[] = [];
    for (const at of [...found].sort((a, b) => a - b)) {
      const shown = await shownRow(fold, transcript, at, reader);
      if (shown.kind === "tool") callers.push(shown);
    }
    return callers.length > 0 ? { callers } : {};
  }

  // A notice as the reader sees it: named as people know things, and linking back to where
  // it came from in the threads they may read.
  async function shownNotice(
    row: NoticeRow,
    reader: Page,
    place: Pick<ShownRow, "order" | "seq" | "turn" | "can" | "versions">,
  ) {
    const { influence: _influence, call: _call, rowId, ...message } = row;
    // A change of model names each model as people know it, in place of its ref.
    if (message.change?.action === "model" && reader.space) {
      const label = await models.modelLabels(reader.space.orgId);
      const { from, to } = message.change;
      message.change = {
        ...message.change,
        ...(from && { from: (await label(from)) ?? from }),
        ...(to && { to: (await label(to)) ?? to }),
      };
    }
    const sentBy = await sentByOf(row, reader);
    const source =
      rowId && (await reader.readable(row.from.threadId))
        ? { threadId: row.from.threadId, rowId }
        : null;
    const ran = await completedOf(row, reader);
    return {
      ...message,
      ...place,
      ...(sentBy && { sentBy }),
      ...(source && { source }),
      ...(ran && { ran }),
    };
  }

  // Everything waiting for the agent to take it in, oldest first, as rows after the transcript's
  // last: each is what the reader will see once it is taken in, marked as waiting, with what they
  // may still do with it. A person's message is its author's to change: to reword unless it was
  // sent as a command, to switch between steering and queueing unless it interrupts, and to take
  // back; a notice is nobody's to change. The fold keeps people's messages and other
  // agents' notices apart; a new kind of input is one more branch here.
  async function shownWaiting(transcript: Transcript, reader: Page): Promise<WaitingRow[]> {
    const inputs = (await reader.waiting()).flatMap(
      (
        input,
      ): ({ seq: number; message: PendingMessage } | { seq: number; notice: NoticeMessage })[] =>
        input.message
          ? [{ seq: input.seq, message: input.message }]
          : input.notice && input.wake
            ? [{ seq: input.seq, notice: input.notice }]
            : [],
    );
    return await Promise.all(
      inputs.map(async (input, index): Promise<WaitingRow> => {
        const place = { order: transcript.rows.length + index, seq: input.seq, turn: null };
        if ("notice" in input) {
          return {
            ...(await shownNotice({ kind: "notice", ...input.notice }, reader, place)),
            waiting: { can: [] },
          };
        }
        const { mode, command, ...message } = input.message;
        const mine = message.author.userId === reader.userId && reader.can.post;
        const can: WaitingAction[] = mine
          ? [
              ...(command ? [] : ["edit" as const]),
              ...(mode === "interrupt" ? [] : ["mode" as const]),
              "remove",
            ]
          : [];
        return {
          kind: "human",
          ...message,
          ...place,
          quiet: false,
          ...shownCommand(command),
          waiting: { mode, can },
        };
      }),
    );
  }

  // The background call a notice tells ended, as the reader may read it where it was made.
  async function completedOf(row: NoticeRow, reader: Page) {
    const call = row.call;
    if (row.type !== "call.ended" || !call) return null;
    const thread = await reader.readable(call.threadId);
    if (!thread) return null;
    const fold = reader.folds.get(thread.id) ?? (await transcripts.of(thread));
    reader.folds.set(thread.id, fold);
    const ran = fold.transcript().rows[fold.indexOf(call.callId)];
    if (ran?.kind !== "tool") return null;
    const { background: _flag, waits: _waits, moved: _moved, ...plain } = ran;
    return { ...plain, ...(await reader.names(ran)) };
  }

  // The call that sent another agent's message, or that was refused past the limit, as the reader
  // may follow it back: in a thread they may read, named as its line there is.
  async function sentByOf(row: NoticeRow | LimitRow, reader: Page) {
    const call = row.call;
    const thread = call && (await reader.readable(call.threadId));
    if (!call || !thread) return null;
    const fold = reader.folds.get(thread.id) ?? (await transcripts.of(thread));
    reader.folds.set(thread.id, fold);
    const sending = fold.transcript().rows[fold.indexOf(call.callId)];
    if (sending?.kind !== "tool") return null;
    const { title, toolset } = await reader.names(sending);
    return {
      threadId: thread.id,
      rowId: sending.id,
      title,
      toolset,
      thread: (await subagents?.find(thread.id))?.name ?? thread.title ?? UNTITLED,
    };
  }

  // The call the subagent's run waits on, as the reader sees it in the subagent's thread.
  async function subagentWaitsOn(threadId: string, reader: Page) {
    const thread = await threads.find(threadId);
    if (!thread) return null;
    const fold = await transcripts.of(threadId);
    const transcript = fold.transcript();
    const index = transcript.rows.findIndex((row) => row.id === transcript.run?.waitingOn);
    if (index === -1) return null;
    // Read as the starter's reader, whose access to it is the starter's.
    const read = { ...reader.read, thread };
    const page = await pageOf(reader.principal, thread, undefined, transcript.rows, read, reader);
    const shown = await shownRow(fold, transcript, index, page);
    return shown.kind === "tool" && shown.state === "waiting" ? shown : null;
  }

  // What the head of the scope's thread shows beyond the scope and what the agent can use there:
  // for a subagent's thread, the subagent and the title of the thread that started it; whether the
  // reader follows it; and, for a reader who may post, whether it is a retired subagent's.
  async function loadHead(scope: ThreadScope): Promise<HeadFacts> {
    const { thread, principal } = scope;
    const parentId = thread.parentThreadId;
    const [subagent, followed, isRetired] = await Promise.all([
      (async () => {
        const summary = parentId ? await subagents?.summaryOf(thread.id) : null;
        if (!summary) return null;
        return { summary, parentTitle: (await threads.find(parentId!))?.title ?? null };
      })(),
      follows.of(principal.userId, [thread.id]),
      scope.can("post") ? retired(thread) : false,
    ]);
    return { subagent, following: followed.has(thread.id), retired: isRetired };
  }

  // The head of the scope's thread, with what the agent can use there, read for it once.
  async function headIn(scope: ThreadScope & { via: Access }) {
    const [capabilities, facts] = await Promise.all([
      options.capabilities.of(scope),
      loadHead(scope),
    ]);
    return { head: headOf({ ...scope, capabilities }, { ...facts, attaching }), capabilities };
  }

  return {
    // The thread as the reader sees it, with its newest rows, reaching back to the first they had
    // not seen, the messages waiting for the agent and the run under way.
    // Another branch, named, reads the same way, with nothing new in it and nothing waiting.
    async detail(read: AccessReader & { via: Access }, branchId?: string): Promise<ThreadDetail> {
      const { thread, principal } = read;
      const id = thread.id;
      const { head, capabilities } = await headIn(read);
      const states = tools.callStatesFor(read, capabilities?.tools, capabilities?.person);
      // Read again on purpose: the capabilities wait on providers for the org's models, and the
      // thread may have moved on meanwhile, so its rows are read from it as it is now.
      const latest = (await threads.find(id)) ?? thread;
      const branch = await branches.branchIn(latest, branchId);
      const current = branch === latest.currentBranchId;
      const fold = await transcripts.of(id, branch);
      const transcript = fold.transcript();
      const reader = await pageOf(
        principal,
        latest,
        branch,
        transcript.rows,
        read,
        undefined,
        states,
      );
      const seen = (await reads.seen(principal.userId, [id])).get(id) ?? 0;
      // A subagent's thread has nothing new in it, and opens at its newest.
      const from =
        thread.parentThreadId || !current ? -1 : newFromOf(transcript, seen, principal.userId);
      const total = transcript.rows.length;
      const start = pageStart(transcript, from === -1 ? total : from);
      const rows = [];
      for (let index = start; index < total; index++) {
        rows.push(await shownRow(fold, transcript, index, reader));
      }
      const indexes = Array.from({ length: total - start }, (_, offset) => start + offset);
      return {
        ...head,
        thread: { ...head.thread, lastEventSeq: Math.max(head.thread.lastEventSeq, fold.last) },
        branch: { id: branch, current },
        rows,
        ...(await callersOf(fold, transcript, indexes, reader)),
        before: start > 0 ? start : null,
        newFrom: from === -1 ? null : transcript.rows[from]!.id,
        earlierUnread: unreadBefore(transcript, from, start, principal.userId),
        waiting: current ? await shownWaiting(transcript, reader) : [],
        run: await shownRun(transcript, thread.id, runTrace, callWaitsFor),
        context: contextFor(transcript, current && head.can.post),
      };
    },

    // The thread as the reader sees it, without its rows.
    async head(read: AccessReader & { via: Access }): Promise<ThreadHead> {
      return (await headIn(read)).head;
    },

    // The rows before the place `before`, at most `limit` of them, or with `at` as many as reach
    // back to the row with that id when it is before them, as the reader sees them; of the branch
    // named, or else the current one. With `unreadFrom`, the row a read opened at, how many rows
    // before the page are still new to the reader.
    async rows(
      read: AccessReader,
      page: {
        before: number;
        limit?: number;
        at?: string;
        branchId?: string;
        unreadFrom?: string;
      },
    ): Promise<RowsPage> {
      const { thread, principal } = read;
      const { before, limit = ROWS_PAGE, at, branchId, unreadFrom } = page;
      const id = thread.id;
      const branch = await branches.branchIn(thread, branchId);
      const fold = await transcripts.of(id, branch);
      const transcript = fold.transcript();
      const reader = await pageOf(principal, thread, branch, transcript.rows, read);
      const end = Math.min(before, transcript.rows.length);
      const target = at === undefined ? -1 : fold.indexOf(at);
      const start = Math.max(0, Math.min(end - limit, target === -1 ? end : target));
      const rows = [];
      for (let index = start; index < end; index++) {
        rows.push(await shownRow(fold, transcript, index, reader));
      }
      const from = unreadFrom === undefined ? -1 : fold.indexOf(unreadFrom);
      const indexes = Array.from({ length: end - start }, (_, offset) => start + offset);
      return {
        rows,
        ...(await callersOf(fold, transcript, indexes, reader)),
        before: start > 0 ? start : null,
        earlierUnread: unreadBefore(transcript, from, start, principal.userId),
      };
    },

    // Delivers, as the reader sees them, the rows events with seq above `after` changed, then the
    // pieces stored so far of the replies in progress and of the output of the calls running, then
    // the rows each new event changes and each piece as it is stored, each exactly once. With the
    // rows go the waiting messages and the run, and any row whose parts that are the reader's
    // changed while the row did not, as when someone else writes and a call can no longer be
    // allowed for now. The thread itself is delivered as the stream opens after events the reader
    // has not seen, and again once it is renamed, moved or set to another model. Listening starts
    // before the stored ones are read, so none falls between the two. Returns the function that
    // stops it once the reader may read the thread and listening has started.
    async follow(
      principal: Principal,
      id: string,
      after: number,
      deliver: (item: ThreadFollowItem | "ended") => void,
    ): Promise<{ stop: () => void; recheck: (full: boolean) => Promise<void> }> {
      // The scope one delivery reads the thread from, as the access rule gives it.
      type Reading = Awaited<ReturnType<typeof access.require>>;
      const first = (await access.require(principal, id)).thread;
      const release = transcripts.hold(id);
      const shared = followThread(id);
      let stopped = false;
      let last = after;
      // The reader's parts of each live row as last delivered, by row id.
      const told = new Map<string, string>();
      // The next piece number to send, by reply.
      const pieces = new Map<string, number>();
      // How far each running call's output was sent, by call.
      const outputs = new Map<string, number>();
      // What is delivered is worked out one thing at a time, in the order it was asked for, so
      // that what two changes at once bring is neither sent twice nor out of order.
      let turn: Promise<void> = Promise.resolve();
      function inTurn(work: () => Promise<void>) {
        const done = turn.then(async () => {
          if (!stopped) await work();
        });
        turn = done.catch(() => {});
        return done;
      }
      // A refusal, as of a reader who may no longer read the thread, ends that delivery alone; any
      // other failure, as of the database, is kept for the next recheck to throw, so the stream
      // fails and the browser connects again rather than being told its access ended.
      let failed: unknown;
      const later = (work: () => Promise<void>) =>
        void inTurn(work).catch((err: unknown) => {
          if (!(err instanceof ServiceError)) failed ??= err;
        });
      // The branch followed, and what the reader could do from each row and its versions as last
      // delivered.
      let branch = first.currentBranchId;
      const able = new Map<string, string>();
      const ableOf = (shown: { can?: readonly string[]; versions?: RowVersions }) =>
        JSON.stringify([shown.can ?? [], shown.versions ?? null]);
      // Each part is told to `to`, from the scope the access rule read of the reader for the
      // delivery, which its parts share and none reads again.
      // A burst's moment, when given, is what it shares with the thread's other followers.
      async function sendRows(
        read: Reading,
        to: (item: ThreadFollowItem) => void = deliver,
        moment?: Moment,
      ) {
        const { thread } = read;
        const fold = await transcripts.of(thread);
        const transcript = fold.transcript();
        const reader = await pageOf(
          principal,
          thread,
          thread.currentBranchId,
          transcript.rows,
          read,
          undefined,
          undefined,
          moment,
        );
        const run = await shownRun(transcript, thread.id, runTrace, callWaitsFor);
        const waiting = await shownWaiting(transcript, reader);
        // Read only for an update that is sent.
        const contextNow = async () =>
          contextFor(transcript, read.can("post") && !(await retired(thread)));
        // Another branch made current starts afresh from its newest rows.
        if (thread.currentBranchId !== branch) {
          branch = thread.currentBranchId;
          told.clear();
          able.clear();
          const total = transcript.rows.length;
          const start = pageStart(transcript, total);
          const rows: ShownRow[] = [];
          for (let index = start; index < total; index++) {
            const shown = await shownRow(fold, transcript, index, reader);
            able.set(shown.id, ableOf(shown));
            rows.push(shown);
          }
          const indexes = Array.from({ length: total - start }, (_, offset) => start + offset);
          last = fold.last;
          to({
            kind: "rows",
            update: {
              seq: last,
              rows,
              ...(await callersOf(fold, transcript, indexes, reader)),
              waiting,
              run,
              context: await contextNow(),
              reset: { branch: { id: branch, current: true }, before: start > 0 ? start : null },
            },
          });
          return;
        }
        const live = await liveIndexes(transcript, reader);
        const rows: ShownRow[] = [];
        const sent: number[] = [];
        for (const [index, row] of transcript.rows.entries()) {
          const changed = fold.changedAt(index) > last;
          // What the reader may do from a row, and its versions, change as rows come after it.
          const actions = ableOf({
            can: rowActions(transcript.rows, index, reader.history.abilities),
            versions: reader.history.versions.get(row.id),
          });
          const unable = able.has(row.id) && able.get(row.id) !== actions;
          able.set(row.id, actions);
          if (!changed && !unable && !live.has(index) && !told.has(row.id)) continue;
          const shown = await shownRow(fold, transcript, index, reader);
          const parts = readerPartsOf(shown);
          if (changed || unable || told.get(row.id) !== parts) {
            rows.push(shown);
            sent.push(index);
          }
          if (live.has(index)) told.set(row.id, parts);
          else told.delete(row.id);
        }
        if (fold.last <= last && rows.length === 0) return;
        last = Math.max(last, fold.last);
        // A call new here comes with the calls above it, which the reader may not have read yet.
        const callers = await callersOf(fold, transcript, sent, reader);
        to({
          kind: "rows",
          update: { seq: last, rows, ...callers, waiting, run, context: await contextNow() },
        });
      }
      // What was sent already is skipped; a piece wholly sent still tells the progress.
      function sendOutput(chunk: LiveChunk, to: (item: ThreadFollowItem) => void = deliver) {
        const known = Math.max(0, (outputs.get(chunk.callId) ?? 0) - chunk.offset);
        const text = chunk.text.slice(known);
        if (!text && !chunk.progress) return;
        outputs.set(
          chunk.callId,
          Math.max(outputs.get(chunk.callId) ?? 0, chunk.offset + chunk.text.length),
        );
        to({ kind: "live", live: { ...chunk, offset: chunk.offset + known, text } });
      }
      function sendDelta(delta: DeltaBatch, to: (item: ThreadFollowItem) => void = deliver) {
        const { messageId, index, texts } = delta;
        const sent = Math.max(0, (pieces.get(messageId) ?? 0) - index);
        if (sent >= texts.length) return;
        pieces.set(messageId, index + texts.length);
        to({
          kind: "delta",
          delta: { ...delta, index: index + sent, texts: texts.slice(sent) },
        });
      }
      // A hint is read from where what it tells of is kept; hints of what was read already cost
      // nothing.
      async function send(hint: ThreadHint) {
        if (hint.kind === "event") {
          mark({ rows: hint.seq > last, background: id });
          return;
        }
        // Reply pieces and call output are told only to a reader who may still read the thread,
        // checked once for each delivery of them.
        if (hint.kind === "live") {
          const chunk = await printed?.tail(hint.callId);
          if (!chunk) return;
          if (!(await readerNow())) return end();
          sendOutput(chunk);
          return;
        }
        const cursor = pieces.get(hint.messageId) ?? 0;
        if (cursor >= hint.upto) return;
        if (!(await readerNow())) return end();
        for (const delta of await shared.piecesOf(hint.messageId, cursor, hint.upto)) {
          sendDelta(delta);
        }
      }
      // After a gap in what this instance heard, all of it is read again.
      async function catchUp() {
        const read = await readerNow();
        if (!read) return end();
        await sendRows(read);
        for (const delta of await deltas.inThread(id)) sendDelta(delta);
        for (const chunk of (await printed?.inThread(id)) ?? []) sendOutput(chunk);
        await sendBackground(read);
        await sendTasks(read);
      }
      // What the access rule reads of the reader now; none once they may no longer read it.
      const readerNow = async () =>
        access.require(principal, id).catch((err: unknown) => {
          if (err instanceof ServiceError) return undefined;
          throw err;
        });
      // What the thread was named, set to and where it was, as last delivered.
      const placeOf = async (thread: Thread) =>
        JSON.stringify([
          thread.title,
          thread.model,
          thread.effort,
          thread.spaceId,
          thread.parentThreadId && (await subagents?.summaryOf(thread.id)),
        ]);
      let place = "";
      const unsubscribe = signals.subscribe(id, (hint) => {
        if (hint.kind === "event") shared.forget();
        later(() => send(hint));
      });
      const stopGap = signals.onGap(() => later(catchUp));
      // The subagents started here, each of which shows where it stands on the line that started
      // it; a start writes here, so they are read again, once some other thread's change asks,
      // after this thread changes.
      let started: Set<string> | null = null;
      const subagentsOf = async () =>
        (started ??= new Set((await threads.children(id)).map((child) => child.id)));
      // Whether a change to the thread is one this stream tells: this one's or its subagents'.
      const ours = async (threadIds: Set<string>) => {
        if (threadIds.has(id)) return true;
        if (threadIds.size === 0) return false;
        const of = await subagentsOf();
        return [...threadIds].some((threadId) => of.has(threadId));
      };
      const stopActivity = signals.onChanged((change) => {
        if (change.read || change.gone || change.tasks || change.activity) return;
        if (change.rows) mark({ rowsOf: change.threadId });
        else if (change.threadId === id) mark({ place: true });
        else mark({ rowsOf: change.threadId });
      });
      // What changed since the stream last told the reader, told in one turn however many changes
      // a burst brings: the reader's access read once, and each part read only when it changed.
      interface Dirty {
        rows: boolean;
        place: boolean;
        // Threads whose rows, tray or tasks changed: this one, its subagents', or others'.
        rowsOf: Set<string>;
        backgroundOf: Set<string>;
        tasksOf: Set<string>;
      }
      let dirty: Dirty | null = null;
      function mark(change: {
        rows?: boolean;
        place?: boolean;
        rowsOf?: string;
        background?: string;
        tasksOf?: string;
      }) {
        if (stopped) return;
        if (!dirty) {
          dirty = {
            rows: false,
            place: false,
            rowsOf: new Set(),
            backgroundOf: new Set(),
            tasksOf: new Set(),
          };
          // A write's hint and its change signals arrive apart; they are gathered for a moment
          // and told in one turn.
          setTimeout(() => later(flush), GATHER_MS);
        }
        if (change.rows) dirty.rows = true;
        if (change.place) dirty.place = true;
        if (change.rowsOf) dirty.rowsOf.add(change.rowsOf);
        if (change.background) dirty.backgroundOf.add(change.background);
        if (change.tasksOf) dirty.tasksOf.add(change.tasksOf);
      }
      async function flush() {
        const changed = dirty;
        dirty = null;
        if (!changed) return;
        const read = await readerNow();
        if (!read) return end();
        const { thread } = read;
        // What the thread's other followers here read alike for the burst, read once for all.
        const moment = shared.momentAt(thread.lastEventSeq);
        if (changed.place) started = null;
        // Where the thread is and what it is set to comes before the rows that follow from it.
        if (changed.place) {
          const now = await placeOf(thread);
          if (now !== place) {
            place = now;
            await sendHead(read);
          }
        }
        if (
          changed.rows ||
          (changed.place && thread.currentBranchId !== branch) ||
          (await ours(changed.rowsOf))
        ) {
          await sendRows(read, deliver, moment);
        }
        const trayChanged = await ours(changed.backgroundOf);
        const tasksChanged =
          changed.tasksOf.size > 0 &&
          !!tasks &&
          changed.tasksOf.has(await (moment.owner ??= moment.keep(tasks.ownerOf(id))));
        // The task list, which the tray counts its subagents' tasks from, is read once for both.
        const list = trayChanged || tasksChanged ? await taskListOf(read, moment) : undefined;
        if (trayChanged) {
          await sendBackground(read, false, deliver, {
            ...(list && { tasks: list }),
            ...(subagents && { subagents: await subagentsAt(moment) }),
            waiting: await (moment.calls ??= moment.keep(needs.load([id]))),
          });
        }
        if (tasksChanged) await sendTasks(read, false, deliver, list);
      }
      // The thread's subagents, retired ones among them, read once for the moment.
      const subagentsAt = async (moment: Moment) =>
        (moment.subagents ??= moment.keep(Promise.resolve(subagents?.ofParents([id]))));
      // The head, with what the agent can use in the thread, loaded only here.
      async function sendHead(read: Reading) {
        const { head } = await headIn(read);
        if (!stopped) deliver({ kind: "thread", head });
      }
      // The reader's task list, from what the moment read of it for everyone when given; none
      // without tasks, or once the reader may no longer read the thread, which the stream says on
      // its own.
      async function taskListOf(read: Reading, moment?: Moment) {
        if (!tasks) return undefined;
        try {
          const loaded =
            moment &&
            (await (moment.tasks ??= moment.keep(
              (async () => {
                const all = await subagentsAt(moment);
                return tasks.loadList(read, {
                  ...(all && { subagents: all }),
                  owner: await (moment.owner ??= moment.keep(tasks.ownerOf(id))),
                });
              })(),
            )));
          return await tasks.listIn(read, { ...(loaded && { loaded }) });
        } catch (err) {
          if (!(err instanceof ServiceError)) throw err;
          return undefined;
        }
      }
      // The thread's task list, told again whenever it differs from what was last told; the one
      // given when read already.
      let toldTasks = "";
      async function sendTasks(
        read: Reading,
        first = false,
        to: (item: ThreadFollowItem) => void = deliver,
        given?: TaskList,
      ) {
        const list = given ?? (await taskListOf(read));
        if (!list) return;
        const text = JSON.stringify(list);
        if (text === toldTasks) return;
        toldTasks = text;
        // An empty list is what the page read already.
        if (!first || list.tasks.length > 0) to({ kind: "tasks", list });
      }
      // The thread's live background work, told again whenever it differs from what was last told;
      // from what the caller read of it already.
      let toldBackground = "";
      async function sendBackground(
        read: Reading,
        first = false,
        to: (item: ThreadFollowItem) => void = deliver,
        given?: TrayGiven,
      ) {
        try {
          const list = await activity.of(read, given);
          const text = JSON.stringify(list);
          if (text === toldBackground) return;
          toldBackground = text;
          // An empty list is what the page read already.
          if (!first || list.items.length > 0) to({ kind: "activity", list });
        } catch (err) {
          // The reader may no longer read the thread, which the stream says on its own.
          if (!(err instanceof ServiceError)) throw err;
        }
      }
      // A subagent changing where it stands changes its starter's dock.
      const stopBackground = signals.onChanged((change) => {
        if (stopped || change.read || change.gone) return;
        // Tasks given to the subagents here count on their lines.
        if (change.tasks && change.threadId !== id) return;
        mark({ background: change.threadId });
      });
      const stopTasks = signals.onChanged((change) => {
        if (!change.tasks || stopped) return;
        mark({ tasksOf: change.threadId });
      });
      // What is stored comes first; what the listeners above hear meanwhile waits its turn. It is
      // read after this returns, so the caller can stop it while it is read.
      later(async () => {
        place = await placeOf(first);
        // Its parts are read together, and told in this order: tasks, rows, reply pieces, call
        // output, tray.
        const read = await readerNow();
        if (!read) return end();
        const parts: ThreadFollowItem[][] = [[], [], [], [], []];
        const into = (part: number) => (item: ThreadFollowItem) => void parts[part]!.push(item);
        await Promise.all([
          sendTasks(read, true, into(0)),
          sendRows(read, into(1)),
          (async () => {
            for (const delta of await deltas.inThread(id)) sendDelta(delta, into(2));
          })(),
          (async () => {
            for (const chunk of (await printed?.inThread(id)) ?? []) sendOutput(chunk, into(3));
          })(),
          sendBackground(read, true, into(4)),
        ]);
        for (const item of parts.flat()) if (!stopped) deliver(item);
        // The thread may have been renamed or set to another model since the reader's page read
        // it, which no later change would tell them; each of those leaves an event.
        if (first.lastEventSeq > after) await sendHead(read);
      });
      function stop() {
        if (stopped) return;
        stopped = true;
        unsubscribe();
        stopGap();
        stopActivity();
        stopTasks();
        stopBackground();
        release();
        shared.unfollow();
      }
      // A delivery whose reader may no longer read the thread ends the stream there.
      function end() {
        if (stopped) return;
        stop();
        deliver("ended");
      }
      return {
        stop,
        // Reads the thread again without a hint: its rows when the log grew past what was sent or
        // another branch is current, and in full also everything else it shows, as after a gap.
        async recheck(full: boolean) {
          await inTurn(async () => {
            if (failed) throw failed;
            const read = await readerNow();
            if (!read) return end();
            const { thread } = read;
            if (thread.lastEventSeq > last || thread.currentBranchId !== branch) {
              await sendRows(read);
            }
            if (!full) return;
            for (const delta of await deltas.inThread(id)) sendDelta(delta);
            for (const chunk of (await printed?.inThread(id)) ?? []) sendOutput(chunk);
            await sendBackground(read);
            await sendTasks(read);
            const now = await placeOf(thread);
            if (now === place) return;
            place = now;
            await sendHead(read);
          }).catch((err: unknown) => {
            if (!(err instanceof ServiceError)) throw err;
          });
        },
      };
    },
  };
}
