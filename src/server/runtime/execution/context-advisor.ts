// How full a thread's model context is, as people see it and as its agent is told: the tokens
// left, the share used and how near the end that is; a quiet notice each time the share used
// passes another level, once each between compactions; and, past the first, hints for long runs.

import type { Notice } from "@/server/journal/notices/index.ts";
import { tokensLabel } from "@/shared/tokens.ts";
import type { ThreadContext } from "@/shared/threads/rows.ts";
import { CONTEXT_LEVELS, type ContextUse, type TranscriptRow } from "@/shared/transcript.ts";

// The share used from which the context shows as nearly full, and as about to be.
const WARNING_PERCENT = 75;
const CRITICAL_PERCENT = 90;
// The share used from which the context shows as half gone, and a compaction is offered.
const OFFER_PERCENT = 50;

function percentOf({ used, window }: { used: number; window: number }) {
  return Math.min(100, Math.floor((used / window) * 100));
}

// The context as the reader sees it, with whether they may compact the thread now: they may post
// and there is something to compact; and whether that is offered: once full, or from half used.
// Null while it is not known.
export function shownContext(
  context: ContextUse | null,
  canPost: boolean,
  compactable: boolean,
): ThreadContext | null {
  if (!context) return null;
  const { used, window, full } = context;
  const compact = canPost && compactable;
  if (!window) return full ? { level: "critical", full, compact, offer: compact } : null;
  const percent = percentOf({ used, window });
  return {
    used,
    window,
    free: Math.max(0, window - used),
    percent,
    level:
      full || percent >= CRITICAL_PERCENT
        ? "critical"
        : percent >= WARNING_PERCENT
          ? "warning"
          : percent >= OFFER_PERCENT
            ? "elevated"
            : "ok",
    full,
    compact,
    offer: compact && (full || percent >= OFFER_PERCENT),
  };
}

// A notice from the system that neither starts the agent nor keeps its run going: shown at once,
// read at its next model call.
function contextNotice(threadId: string, text: string, context: Notice["context"]): Notice {
  return {
    kind: "context",
    source: { threadId, name: "System", main: true },
    text,
    influence: [],
    wake: false,
    ...(context && { context }),
  };
}

// The notice telling the agent the context `now` passed a level it was not told of yet, from what
// it was told `before`: the highest such level only. Null when it passed none.
export function thresholdNotice(
  threadId: string,
  before: Pick<ContextUse, "noticed"> | null,
  now: { used: number; window: number },
): Notice | null {
  const percent = percentOf(now);
  const level = CONTEXT_LEVELS.findLast((each) => percent >= each && each > (before?.noticed ?? 0));
  if (!level) return null;
  const { used, window } = now;
  const free = Math.max(0, window - used);
  const text = [
    `Context ${percent}% used: ${tokensLabel(used)} of ${tokensLabel(window)}, ${tokensLabel(free)} free.`,
    ...(level === CRITICAL_PERCENT ? ["Compact at the next natural break."] : []),
  ].join(" ");
  return contextNotice(threadId, text, { level, used, window });
}

// The key a context notice is made once by in a branch: its level, again after each compaction.
export function thresholdKey(branchId: string, compactedAt: number, notice: Notice) {
  return `context:${branchId}:${compactedAt}:${notice.context?.level ?? 0}`;
}

// How many calls since the last hint or compaction earn a checkpoint hint, and how many reads in a
// row a subagent hint.
export const CHECKPOINT_CALLS = 20;
export const SUBAGENT_READS = 8;

// The hint a long run is given with the step that used `used`, once its context passed the first
// level, `noticed` counting a level that very step passed: hand the reading still to do to a
// subagent after many reads in a row, where it may start one; else note a checkpoint after many
// calls. Counted from the run's calls in the transcript since its last hint or the last
// compaction, then the calls the step just `asked` for, so the hint goes out with the step's level
// notice and the same count. It says how many calls it counted: a model asking for many at once
// reads it after all of them ran, and loses count of what it read. A run resumed after a decision
// counts the same. Null when none is due.
export function hintNotice(
  threadId: string,
  rows: readonly TranscriptRow[],
  runId: string,
  opts: {
    asked: readonly string[];
    noticed: number;
    readOnly: (toolId: string) => boolean;
    subagents: boolean;
    used: number;
    window: number;
  },
): Notice | null {
  if (opts.noticed < CONTEXT_LEVELS[0]) return null;
  const since =
    rows.findLastIndex(
      (row) =>
        row.kind === "compaction" ||
        (row.kind === "notice" && row.type === "context" && !!row.context?.hint),
    ) + 1;
  const calls = [
    ...rows
      .slice(since)
      .flatMap((row) =>
        row.kind === "tool" && row.runId === runId && !row.within && !row.background
          ? [row.toolId]
          : [],
      ),
    ...opts.asked,
  ];
  let streak = 0;
  while (streak < calls.length && opts.readOnly(calls[calls.length - 1 - streak]!)) streak += 1;
  const { used, window } = opts;
  if (opts.subagents && streak >= SUBAGENT_READS) {
    return contextNotice(
      threadId,
      `${streak} read-only calls in a row. Hand the reading still to do to a subagent, not what these ${streak} read, and keep its findings, not its reading.`,
      { hint: "subagent", used, window },
    );
  }
  if (calls.length >= CHECKPOINT_CALLS) {
    return contextNotice(
      threadId,
      `${calls.length} tool calls since the last checkpoint. Note what is done and what is left; compact if this is a natural break.`,
      { hint: "checkpoint", used, window },
    );
  }
  return null;
}

// The key a hint is made once by in a run: how many it was given before.
export function hintKey(runId: string, rows: readonly TranscriptRow[]) {
  const given = rows.filter(
    (row) => row.kind === "notice" && row.type === "context" && !!row.context?.hint,
  ).length;
  return `context:hint:${runId}:${given}`;
}
