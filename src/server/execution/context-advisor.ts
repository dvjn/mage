// How full a thread's model context is, as people see it: the tokens left, the share used and how
// near the end that is.

import type { ThreadContext } from "@/shared/threads/rows.ts";
import type { ContextUse } from "@/shared/transcript.ts";

// The share used from which the context shows as nearly full, and as about to be.
export const WARNING_PERCENT = 75;
export const CRITICAL_PERCENT = 90;

// The context as the reader sees it, with whether they may compact the thread now: they may post
// and there is something to compact. Null while it is not known.
export function shownContext(
  context: ContextUse | null,
  canPost: boolean,
  compactable: boolean,
): ThreadContext | null {
  if (!context) return null;
  const { used, window } = context;
  const percent = Math.min(100, Math.floor((used / window) * 100));
  return {
    used,
    window,
    free: Math.max(0, window - used),
    percent,
    level: percent >= CRITICAL_PERCENT ? "critical" : percent >= WARNING_PERCENT ? "warning" : "ok",
    compact: canPost && compactable,
  };
}
