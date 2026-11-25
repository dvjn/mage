// Tries the last run that failed or was stopped again.

import { RotateCcwIcon } from "lucide-react";

import { Button } from "@/web/components/ui/button";

// Named for what trying again does, Retry unless told otherwise.
export function RetryButton({ onRetry, label = "Retry" }: { onRetry: () => void; label?: string }) {
  return (
    <Button size="xs" variant="outline" onClick={onRetry}>
      <RotateCcwIcon />
      {label}
    </Button>
  );
}
