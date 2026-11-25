// How full the model's context is, in the composer's row: a ring that fills with the share of the
// window the last request used, its colour stepping up at each level the server marks. Hovering
// names the numbers; pressing opens the share as a large number over a bar in the same colour, with
// what is free and compacting, where the server offers it. Nothing shows while the window is not
// known.

import { cn } from "cn";
import { FoldVerticalIcon } from "lucide-react";
import { useState } from "react";

import { tokensLabel } from "@/shared/tokens.ts";
import type { ThreadContext } from "@/shared/threads/rows.ts";
import { Button } from "@/web/components/ui/button";
import { InputGroupButton } from "@/web/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/web/components/ui/popover";
import { WithTooltip } from "@/web/components/with-tooltip";

// The colour holds on hover and while open, over the button's own.
const LEVEL = {
  ok: "text-muted-foreground hover:text-muted-foreground aria-expanded:text-muted-foreground",
  elevated: "text-foreground hover:text-foreground aria-expanded:text-foreground",
  warning: "text-warning hover:text-warning aria-expanded:text-warning",
  critical: "text-destructive hover:text-destructive aria-expanded:text-destructive",
} as const;

// The bar's fill, in the ring's colour for each level.
const FILL = {
  ok: "bg-muted-foreground",
  elevated: "bg-foreground",
  warning: "bg-warning",
  critical: "bg-destructive",
} as const;

export function ContextIndicator({
  context,
  onCompact,
}: {
  context: ThreadContext;
  onCompact?: () => void;
}) {
  const { used, window, free, percent, level, offer } = context;
  if (used === undefined || window === undefined || free === undefined || percent === undefined)
    return null;
  return (
    <KnownContext
      {...{ used, window, free, percent, level }}
      onCompact={offer ? onCompact : undefined}
    />
  );
}

// Apart, so a popover left open closes with the indicator when the window stops being known.
function KnownContext({
  used,
  window,
  free,
  percent,
  level,
  onCompact: compact,
}: Required<Pick<ThreadContext, "used" | "window" | "free" | "percent" | "level">> & {
  onCompact?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const summary = `${tokensLabel(used)} of ${tokensLabel(window)} used, ${tokensLabel(free)} free`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <WithTooltip label={summary}>
        <PopoverTrigger
          render={
            <InputGroupButton
              size="icon-sm"
              aria-label={`Context: ${summary}`}
              // Pressed like Attach and Send beside it, which the button leaves out for popups.
              className={cn("shrink-0 active:translate-y-px", LEVEL[level])}
            />
          }
        >
          <ContextRing percent={percent} />
        </PopoverTrigger>
      </WithTooltip>
      <PopoverContent side="top" align="end" className="tabular-nums">
        <PopoverTitle className="flex items-baseline gap-1.5 font-normal text-muted-foreground">
          <span className="text-3xl leading-none font-semibold text-foreground">{percent}%</span> of
          context used
        </PopoverTitle>
        <div aria-hidden className="h-2 overflow-hidden rounded-full bg-muted">
          <div
            className={cn("h-full rounded-full", FILL[level])}
            style={{ width: `${Math.min(percent, 100)}%` }}
          />
        </div>
        <div className="flex min-h-7 items-center justify-between gap-2">
          <PopoverDescription>
            {tokensLabel(free)} free of {tokensLabel(window)}
          </PopoverDescription>
          {compact && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setOpen(false);
                compact();
              }}
            >
              <FoldVerticalIcon />
              Compact
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// A ring filled clockwise from the top by `percent`, over a faint full track, in the current colour;
// drawn on the icons' 24-unit grid with their stroke, so it weighs the same as the icons beside it.
function ContextRing({ percent }: { percent: number }) {
  const radius = 10;
  const length = 2 * Math.PI * radius;
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-4 -rotate-90">
      <circle
        cx="12"
        cy="12"
        r={radius}
        fill="none"
        strokeWidth="2"
        className="stroke-current opacity-25"
      />
      <circle
        cx="12"
        cy="12"
        r={radius}
        fill="none"
        strokeWidth="2"
        strokeDasharray={length}
        strokeDashoffset={length * (1 - Math.min(percent, 100) / 100)}
        className="stroke-current"
      />
    </svg>
  );
}
