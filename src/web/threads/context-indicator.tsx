// How much of the model's context is left, in the composer's row: the tokens free, and on hover how
// many of the window the last request used. Its colour follows how near the end it is; the words
// stay, so the colour is never all it says. Nothing shows while the window is not known. Where the
// server offers it, a reader can compact the thread beside it.

import { cn } from "cn";
import { FoldVerticalIcon } from "lucide-react";

import { tokensLabel } from "@/shared/tokens.ts";
import type { ThreadContext } from "@/shared/threads/rows.ts";
import { Button } from "@/web/components/ui/button";
import { WithTooltip } from "@/web/components/with-tooltip";

const LEVEL = {
  ok: "text-muted-foreground",
  warning: "text-warning",
  critical: "text-destructive",
} as const;

export function ContextIndicator({
  context,
  onCompact,
}: {
  context: ThreadContext;
  onCompact?: () => void;
}) {
  if (context.free === undefined || context.used === undefined || context.window === undefined)
    return null;
  const used = `${tokensLabel(context.used)} of ${tokensLabel(context.window)} used`;
  const compact = onCompact && context.offer;
  return (
    <>
      <WithTooltip label={used}>
        <span
          role="status"
          aria-label={`Context: ${tokensLabel(context.free)} free, ${used}`}
          tabIndex={0}
          className={cn(
            "ml-auto inline-flex h-7 shrink-0 items-center rounded-md px-2 text-sm font-medium whitespace-nowrap tabular-nums outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            LEVEL[context.level],
          )}
        >
          {tokensLabel(context.free)} free
        </span>
      </WithTooltip>
      {compact && (
        <WithTooltip label="Compact">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Compact"
            className="shrink-0 text-muted-foreground"
            onClick={onCompact}
          >
            <FoldVerticalIcon />
          </Button>
        </WithTooltip>
      )}
    </>
  );
}
