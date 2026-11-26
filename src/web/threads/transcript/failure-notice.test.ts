import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import type { FailureRow } from "@/shared/threads/rows.ts";
import { FailureNotice } from "@/web/threads/transcript/failure-notice";

// The retry button as it was last given, so its action can be pressed without a browser.
const shown = vi.hoisted(() => ({ onRetry: undefined as (() => void) | undefined }));

vi.mock("@/web/threads/transcript/retry-button", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/web/threads/transcript/retry-button")>();
  return {
    RetryButton: (props: Parameters<typeof actual.RetryButton>[0]) => {
      shown.onRetry = props.onRetry;
      return actual.RetryButton(props);
    },
  };
});

const capped: FailureRow = {
  kind: "failure",
  id: "f",
  order: 1,
  seq: 2,
  turn: null,
  runId: "run-1",
  error: "",
  failure: "step_limit",
  canRetry: true,
};

describe("FailureNotice", () => {
  it("says a run reached its step limit and offers to carry it on", () => {
    const retry = vi.fn();
    const html = renderToStaticMarkup(
      createElement(FailureNotice, { row: capped, actions: { retry } }),
    );

    expect(html).toContain("The agent reached its step limit.");
    expect(html).toContain("Continue");
    expect(html).not.toContain("Retry");
    shown.onRetry?.();
    expect(retry).toHaveBeenCalledOnce();
  });
});
