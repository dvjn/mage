// Text with its line breaks, cut to a few lines, with Show more when it runs longer, which opens it
// in place.

import { cn } from "cn";
import { useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/web/components/ui/button";

const CLAMPS = { 2: "line-clamp-2", 3: "line-clamp-3" } as const;

export function ClampedText({
  text,
  lines = 2,
  className,
}: {
  text: string;
  lines?: keyof typeof CLAMPS;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || open) return;
    const measure = () => setCut(element.scrollHeight > element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      <span
        ref={ref}
        className={cn("break-words whitespace-pre-wrap", !open && CLAMPS[lines], className)}
      >
        {text}
      </span>
      {(cut || open) && (
        <Button
          size="xs"
          variant="link"
          className="h-auto p-0"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : "Show more"}
        </Button>
      )}
    </span>
  );
}
