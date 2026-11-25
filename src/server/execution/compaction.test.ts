import { describe, expect, it } from "vite-plus/test";

import type { AgentRow, HumanRow } from "@/shared/transcript.ts";

import { keptLine, midTask, plainSummary, summaryAsk } from "./compaction.ts";

const ada = { kind: "user", userId: "ada", name: "Ada", former: false } as const;

const rows = [
  {
    kind: "human",
    id: "h1",
    seq: 1,
    author: ada,
    postedAt: "",
    text: "Rename it twice",
    quiet: false,
  },
  {
    kind: "agent",
    id: "a2",
    seq: 2,
    runId: "r1",
    model: null,
    startedAt: "",
    text: "Renamed once.",
    reasoning: "",
    thoughtMs: null,
    status: "completed",
    usage: null,
    retried: false,
  },
] satisfies [HumanRow, AgentRow];

describe("the summary written on its own", () => {
  const text = (input: Partial<Parameters<typeof plainSummary>[0]>) =>
    (
      plainSummary({ threadId: "t", previous: null, rows, focus: "", ...input }).request
        .messages[0] as { text: string }
    ).text;

  it("asks for the agent's task to carry on when the cut is inside its run, as the thread's own ask does", () => {
    expect(text({ inRun: true })).toBe(
      `The conversation:\n[Ada]: Rename it twice\n[Agent]: Renamed once.\n\n${midTask("the agent")}`,
    );
    expect(text({})).not.toContain(midTask("the agent"));
    expect(summaryAsk({ previous: false, kept: null, inRun: true })).toContain(midTask("you"));
  });

  it("names where the kept part starts, in the words the thread's own ask uses", () => {
    const step = { text: "", tools: ["thread__rename", "thread__compact"] };
    expect(text({ kept: step })).toContain(keptLine(step, "the agent"));
    expect(keptLine(step, "the agent")).toBe(
      "Summarise the conversation before the agent's step that called thread__rename, thread__compact. That and all after it are kept word for word: leave them out.",
    );
    expect(summaryAsk({ previous: false, kept: step })).toContain(keptLine(step, "you"));
    expect(keptLine(rows[0], "the agent")).toBe(keptLine(rows[0], "you"));
    expect(keptLine({ ...rows[0], text: "Big\n^status 400" }, "you")).toContain(
      'starts "Big ^status 400"',
    );
  });
});
