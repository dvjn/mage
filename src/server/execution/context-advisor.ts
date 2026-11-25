// How full a thread's model context is, as people see it and as its agent is told: the tokens
// left, the share used and how near the end that is; and a quiet notice each time the share used
// passes another level, once each between compactions.

import type { Notice } from "@/server/queue/notices.ts";
import { tokensLabel } from "@/shared/tokens.ts";
import type { ThreadContext } from "@/shared/threads/rows.ts";
import { CONTEXT_LEVELS, type ContextUse } from "@/shared/transcript.ts";

// The share used from which the context shows as nearly full, and as about to be.
export const WARNING_PERCENT = 75;
export const CRITICAL_PERCENT = 90;
// The share used from which the context shows as half gone, and a compaction is offered.
export const OFFER_PERCENT = 50;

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
