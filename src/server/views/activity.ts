// What a reader's tray shows of a thread: what runs or waits in it, the jobs, timers, schedules and
// webhooks set in it and the subagents its agent started, each with the row that holds its card,
// what the reader may do with it, and whether it asks for their attention; what ended leaves once
// they have seen its kind.

import type { Subagents } from "@/server/runtime/subagents/index.ts";
import { influenceIn } from "@/server/policy/influence/index.ts";
import type { Tools } from "@/server/capabilities/tools/index.ts";

import type { ThreadScope } from "@/server/policy/access/index.ts";
import type { WaitingCall, WaitingLoaded } from "@/server/runtime/calls/index.ts";
import type { Principal } from "@/server/platform/identity.ts";
import type { Tasks } from "@/server/runtime/tasks/index.ts";
import { type ActivityList, type TrayKind, trayKindOf } from "@/shared/jobs.ts";
import type { Task, TaskList } from "@/shared/tasks.ts";
import { attentionOf, liveFor, subagentStatus, underway } from "./tray.ts";
import type { ToolRow as TranscriptToolRow, TranscriptRow } from "@/shared/transcript.ts";

import type { Thread, ThreadStore } from "@/server/journal/thread/index.ts";
import type { Transcripts } from "@/server/journal/transcripts/index.ts";

import type { Needs } from "./needs.ts";
import type { Reads } from "./reads.ts";

export interface ActivityOptions {
  threads: Pick<ThreadStore, "findAll">;
  transcripts: Pick<Transcripts, "of">;
  tools: Pick<Tools, "namesIn" | "present" | "callStatesFor">;
  needs: Pick<Needs, "of">;
  reads: Pick<Reads, "activitySeen" | "markActivity">;
  subagents?: Pick<Subagents, "ofParents">;
  tasks?: Pick<Tasks, "listIn">;
  now?: () => Date;
}

export type Activity = ReturnType<typeof createActivity>;

type Presenter = Awaited<ReturnType<Tools["present"]>>;
export type Started = Awaited<ReturnType<Subagents["ofParents"]>>[number];

// What the caller read already of what the tray is worked out from: the thread's subagents,
// retired ones among them, what of its calls waits for a person as read for every reader, and the
// reader's task list.
export interface TrayGiven {
  subagents?: readonly Started[];
  waiting?: WaitingLoaded;
  tasks?: TaskList;
}

// What the tray of a thread is worked out from, read once for its reader.
export interface TrayLoaded {
  at: Date;
  rows: readonly TranscriptRow[];
  // When the reader last saw each kind of the thread's activity.
  seen: ReadonlyMap<string, number>;
  present: Presenter;
  // What waits in the thread, by the call's row.
  waiting: ReadonlyMap<string, WaitingCall>;
  // What each call the tray shows is called, by its row.
  titles: ReadonlyMap<string, string>;
  // The subagents its agent started that are not retired, with their threads, and what waits in
  // those that need someone.
  started: readonly Started[];
  childThreads: ReadonlyMap<string, Pick<Thread, "id" | "updatedAt">>;
  waitingIn: ReadonlyMap<string, readonly WaitingCall[]>;
  tasks: readonly Task[];
  // Whether the reader may post in the thread, and so in its subagents'.
  mayPost: boolean;
}

// The tool rows among the rows.
function toolRowsOf(rows: readonly TranscriptRow[]) {
  return rows.filter((row): row is TranscriptToolRow => row.kind === "tool");
}

// The calls the tray shows under their tool's name: those waiting for a decision, jobs, and work
// under way that is not a schedule's or a webhook's.
export function titledIn(
  rows: readonly TranscriptRow[],
  present: Presenter,
  waiting: ReadonlyMap<string, WaitingCall>,
): TranscriptToolRow[] {
  return toolRowsOf(rows).filter((row) => {
    if (waiting.get(row.id)?.waitsFor === "decision") return true;
    const work = present(row).work;
    if (work?.kind === "job") return true;
    return !!work && underway(work) && (work.schedule?.name ?? work.webhook?.name) == null;
  });
}

// What the reader's tray shows of the thread, from what was read for it.
export function trayOf(loaded: TrayLoaded): ActivityList {
  const { at, rows, seen, present, waiting, titles, mayPost } = loaded;
  const items: ActivityList["items"] = [];
  const titleOf = (row: TranscriptToolRow) => titles.get(row.id) ?? row.toolId;
  const add = (item: ActivityList["items"][number]) => {
    const seenAt = seen.get(trayKindOf(item.work));
    if (!liveFor(item.work, seenAt)) return;
    const attention = attentionOf(item.work, at);
    items.push({ ...item, ...(attention && { attention }) });
  };
  for (const [index, row] of rows.entries()) {
    if (row.kind !== "tool") continue;
    const waits = waiting.get(row.id);
    // A call waiting for a decision, whoever may make it; the others see it wait.
    if (waits?.waitsFor === "decision") {
      add({
        rowId: row.id,
        title: titleOf(row),
        work: {
          kind: "decision",
          status: "waiting",
          canDecide: waits.canAct,
          startedAt: row.requestedAt,
          canCancel: false,
        },
      });
    }
    const work = present(row).work;
    if (work?.kind === "job") {
      // Whose words the agent had read when it asked for the call.
      const steering = influenceIn(rows.slice(0, index));
      const by = [...new Set(steering.map((one) => one.name))].join(", ");
      add({
        rowId: row.id,
        title: titleOf(row),
        work: { ...work, ...(work.status === "waiting" && { canDecide: !!waits?.canAct }) },
        ...(by && { by }),
      });
    } else if (work && underway(work)) {
      add({
        rowId: row.id,
        title: work.schedule?.name ?? work.webhook?.name ?? titleOf(row),
        work,
      });
    }
  }
  for (const { record, summary } of loaded.started) {
    const child = loaded.childThreads.get(record.threadId);
    if (!child) continue;
    const { state, needs } = summary;
    const its = loaded.tasks.filter(
      (task) => task.assignee?.kind === "subagent" && task.assignee.threadId === record.threadId,
    );
    // What it waits on asks only the readers who may decide or answer it.
    const childRun = needs ? loaded.waitingIn.get(child.id) : null;
    const waiting = childRun?.find((one) => !one.call.background) ?? null;
    const waitingRow = waiting?.call.id;
    add({
      rowId: record.threadId,
      title: record.name,
      work: {
        kind: "subagent",
        status: subagentStatus(state, needs),
        ...(needs && { canDecide: !!waiting?.canAct }),
        subagent: {
          threadId: record.threadId,
          state,
          ...(needs && { needs }),
          ...(its.length > 0 && {
            tasks: {
              done: its.filter((task) => task.status === "done").length,
              total: its.length,
            },
          }),
          ...(waitingRow && { waitingRow }),
        },
        startedAt: record.createdAt.toISOString(),
        ...(state === "stopped" && {
          endedAt: child.updatedAt.toISOString(),
        }),
        // A subagent's thread is read and posted in as its starter's is.
        canCancel: state === "working" && mayPost,
      },
    });
  }
  return { items };
}

export function createActivity(options: ActivityOptions) {
  const { threads, transcripts, tools, reads, subagents, tasks, needs } = options;
  const now = options.now ?? (() => new Date());

  // Everything the reader's tray of the thread is worked out from, each read once: its rows, what
  // its calls show, what waits in it, what the reader has seen, the subagents its agent started,
  // and its tasks; what the caller gives is not read again.
  async function load(
    scope: ThreadScope & { principal: Principal },
    given: TrayGiven = {},
  ): Promise<TrayLoaded> {
    const { thread, principal, space } = scope;
    const at = now();
    // The thread's subagents, retired ones among them, read once for the tray and its tasks.
    const [seen, fold, all] = await Promise.all([
      reads.activitySeen(principal.userId, thread.id),
      transcripts.of(thread),
      given.subagents ?? subagents?.ofParents([thread.id]),
    ]);
    const { rows } = fold.transcript();
    const present = await tools.present(scope, toolRowsOf(rows));
    // The space's tools and the reader as they reach this thread tree, read once for its calls
    // and its subagents'.
    const states = tools.callStatesFor(scope);
    const waiting = new Map(
      (
        (await needs.of({ userId: principal.userId, states }, [thread.id], given.waiting)).get(
          thread.id,
        ) ?? []
      ).map((one) => [one.call.id, one]),
    );
    const names = tools.namesIn(space);
    const titles = new Map<string, string>();
    for (const row of titledIn(rows, present, waiting)) {
      titles.set(row.id, (await names(row)).title);
    }
    const list =
      given.tasks ?? (await tasks?.listIn(scope, { ...(all && { subagents: all }), rows }));
    const started = (all ?? []).filter(({ summary }) => summary.state !== "archived");
    // Their threads, and what waits on those that need someone, read once for them all.
    const childThreads = new Map(
      (await threads.findAll(started.map(({ record }) => record.threadId))).map((one) => [
        one.id,
        one,
      ]),
    );
    const needing = started
      .filter(({ summary }) => summary.needs)
      .map(({ record }) => record.threadId);
    const waitingIn =
      needing.length > 0
        ? await needs.of({ userId: principal.userId, states }, needing)
        : new Map<string, WaitingCall[]>();
    return {
      at,
      rows,
      seen,
      present,
      waiting,
      titles,
      started,
      childThreads,
      waitingIn,
      tasks: list?.tasks ?? [],
      mayPost: scope.can("post"),
    };
  }

  // What runs or waits in the thread, and the timers, schedules and webhooks set in it, each with
  // the row that holds its card; what the reader may do with them is theirs to do from here.
  async function activityOf(
    scope: ThreadScope & { principal: Principal },
    given?: TrayGiven,
  ): Promise<ActivityList> {
    return trayOf(await load(scope, given));
  }

  return {
    // The live activity of the thread, as the reader sees it, from what the caller gives of it.
    of: activityOf,

    // Notes that the reader has seen a kind of it, so what ended leaves their tray.
    async seen(scope: ThreadScope & { principal: Principal }, kind: TrayKind) {
      await reads.markActivity(scope.principal.userId, scope.thread.id, kind);
      return activityOf(scope);
    },
  };
}
