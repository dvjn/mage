import { describe, expect, it } from "vite-plus/test";

import { tokensLabel } from "@/shared/tokens.ts";
import type { TranscriptRow } from "@/shared/transcript.ts";

import {
  CHECKPOINT_CALLS,
  hintKey,
  hintNotice,
  shownContext,
  SUBAGENT_READS,
  thresholdNotice,
} from "./context-advisor.ts";

describe("shownContext", () => {
  const at = (used: number) =>
    shownContext({ used, window: 200_000, noticed: 0, full: false }, true, true);

  it("tells the tokens free and the share used", () => {
    expect(at(150_000)).toEqual({
      used: 150_000,
      window: 200_000,
      free: 50_000,
      percent: 75,
      level: "warning",
      full: false,
      compact: true,
      offer: true,
    });
  });

  it("steps up from half used, warns from 75% and is critical from 90%", () => {
    expect(at(98_000)?.level).toBe("ok");
    expect(at(100_000)?.level).toBe("elevated");
    expect(at(149_999)?.level).toBe("elevated");
    expect(at(150_000)?.level).toBe("warning");
    expect(at(179_999)?.level).toBe("warning");
    expect(at(180_000)?.level).toBe("critical");
  });

  it("never has less than nothing free", () => {
    expect(at(250_000)).toMatchObject({ free: 0, percent: 100, level: "critical" });
  });

  it("lets the reader compact only when they may post and there is something to compact", () => {
    expect(
      shownContext({ used: 1, window: 2, noticed: 0, full: false }, false, true)?.compact,
    ).toBe(false);
    expect(
      shownContext({ used: 1, window: 2, noticed: 0, full: false }, true, false)?.compact,
    ).toBe(false);
  });

  it("is critical once full, with the numbers only where the window is known", () => {
    expect(
      shownContext({ used: 200_000, window: 200_000, noticed: 75, full: true }, true, true),
    ).toMatchObject({ free: 0, level: "critical", full: true, compact: true });
    expect(shownContext({ used: 0, window: null, noticed: 0, full: true }, false, true)).toEqual({
      level: "critical",
      full: true,
      compact: false,
      offer: false,
    });
  });

  it("offers a compaction from half used, or once full, to a reader who may compact", () => {
    expect(at(99_999)?.offer).toBe(false);
    expect(at(100_000)?.offer).toBe(true);
    expect(
      shownContext({ used: 1, window: 200_000, noticed: 0, full: true }, true, true)?.offer,
    ).toBe(true);
    expect(
      shownContext({ used: 150_000, window: 200_000, noticed: 0, full: false }, false, true),
    ).toMatchObject({ offer: false });
  });

  it("is nothing while the context or its window is not known", () => {
    expect(shownContext(null, true, true)).toBeNull();
    expect(shownContext({ used: 1, window: null, noticed: 0, full: false }, true, true)).toBeNull();
  });
});

describe("thresholdNotice", () => {
  const window = 200_000;
  const told = (noticed: 0 | 50 | 75 | 90) => ({ noticed });

  it("tells, quietly, of a level passed, in tokens", () => {
    expect(thresholdNotice("t", told(0), { used: 150_000, window })).toEqual({
      kind: "context",
      source: { threadId: "t", name: "System", main: true },
      text: "Context 75% used: 150k of 200k, 50k free.",
      influence: [],
      wake: false,
      context: { level: 75, used: 150_000, window },
    });
    expect(thresholdNotice("t", null, { used: 100_000, window })?.context?.level).toBe(50);
  });

  it("asks for a compaction at 90%", () => {
    expect(thresholdNotice("t", told(75), { used: 185_000, window })?.text).toBe(
      "Context 92% used: 185k of 200k, 15k free. Compact at the next natural break.",
    );
  });

  it("tells only the highest of the levels passed at once", () => {
    expect(thresholdNotice("t", told(0), { used: 160_000, window })?.context?.level).toBe(75);
  });

  it("tells nothing below 50%, nor of a level told already", () => {
    expect(thresholdNotice("t", told(0), { used: 99_999, window })).toBeNull();
    expect(thresholdNotice("t", told(75), { used: 160_000, window })).toBeNull();
    expect(thresholdNotice("t", told(90), { used: 199_000, window })).toBeNull();
  });
});

describe("tokensLabel", () => {
  it("says thousands as k and millions as M", () => {
    expect(tokensLabel(850)).toBe("850");
    expect(tokensLabel(50_000)).toBe("50k");
    expect(tokensLabel(149_600)).toBe("150k");
    expect(tokensLabel(1_000_000)).toBe("1M");
    expect(tokensLabel(1_250_000)).toBe("1.3M");
  });
});

describe("hintNotice", () => {
  let seq = 0;
  const call = (toolId: string, runId = "r1") =>
    ({ kind: "tool", id: `c${++seq}`, seq, runId, toolId }) as TranscriptRow;
  const reads = (count: number, runId?: string) =>
    Array.from({ length: count }, () => call("files.read", runId));
  const writes = (count: number) => Array.from({ length: count }, () => call("files.write"));
  const hinted = (hint: string) =>
    ({ kind: "notice", id: `n${++seq}`, seq, type: "context", context: { hint } }) as TranscriptRow;
  const opts = {
    asked: [] as string[],
    noticed: 50,
    readOnly: (toolId: string) => toolId === "files.read",
    subagents: true,
    used: 100_000,
    window: 200_000,
  };
  const hintOf = (rows: TranscriptRow[], more: Partial<typeof opts> = {}) =>
    hintNotice("t", rows, "r1", { ...opts, ...more })?.context?.hint ?? null;

  it("gives none before the first level is passed", () => {
    expect(hintOf(writes(CHECKPOINT_CALLS), { noticed: 0 })).toBeNull();
  });

  it("counts the calls the step just asked for, at the tokens it used, and says how many", () => {
    const notice = hintNotice("t", reads(SUBAGENT_READS - 2), "r1", {
      ...opts,
      asked: Array.from({ length: 10 }, () => "files.read"),
      used: 120_000,
    });
    expect(notice).toMatchObject({ wake: false, context: { hint: "subagent", used: 120_000 } });
    expect(notice?.text).toMatch(/^16 read-only calls in a row\. .*not what these 16 read/);
    const checkpoint = hintNotice("t", writes(CHECKPOINT_CALLS - 1), "r1", {
      ...opts,
      asked: ["files.write", "files.write"],
    });
    expect(checkpoint?.text).toMatch(/^21 tool calls since the last checkpoint\./);
  });

  it("asks for a checkpoint after so many calls, then again after as many more", () => {
    expect(hintOf(writes(CHECKPOINT_CALLS - 1))).toBeNull();
    const first = writes(CHECKPOINT_CALLS);
    expect(hintNotice("t", first, "r1", opts)?.text).toBe(
      "20 tool calls since the last checkpoint. Note what is done and what is left; compact if this is a natural break.",
    );
    const after = [...first, hinted("checkpoint"), ...writes(CHECKPOINT_CALLS - 1)];
    expect(hintOf(after)).toBeNull();
    expect(hintOf([...after, call("files.write")])).toBe("checkpoint");
  });

  it("counts again after a compaction", () => {
    const compacted = { kind: "compaction", id: "k", seq: ++seq } as TranscriptRow;
    expect(hintOf([...writes(CHECKPOINT_CALLS), compacted])).toBeNull();
  });

  it("hands the reading still to do to a subagent after so many reads in a row, first", () => {
    expect(hintOf(reads(SUBAGENT_READS - 1))).toBeNull();
    expect(hintNotice("t", [...writes(15), ...reads(SUBAGENT_READS)], "r1", opts)?.text).toBe(
      "8 read-only calls in a row. Hand the reading still to do to a subagent, not what these 8 read, and keep its findings, not its reading.",
    );
    expect(hintOf([...writes(15), ...reads(SUBAGENT_READS - 2)])).toBe("checkpoint");
    expect(hintOf([...writes(13), ...reads(SUBAGENT_READS - 2)])).toBeNull();
    expect(hintOf([...writes(20), ...reads(SUBAGENT_READS)])).toBe("subagent");
  });

  it("resets the streak at a write, and gives no subagent hint where none may be started", () => {
    expect(hintOf([...reads(4), call("files.write"), ...reads(4)])).toBeNull();
    expect(hintOf(reads(SUBAGENT_READS), { subagents: false })).toBeNull();
  });

  it("counts only this run's calls, from the transcript, so a resumed run counts the same", () => {
    expect(hintOf([...reads(SUBAGENT_READS, "r0")])).toBeNull();
    const rows = reads(SUBAGENT_READS);
    expect(hintOf(rows)).toBe("subagent");
    expect(hintKey("r1", rows)).toBe("context:hint:r1:0");
    expect(hintKey("r1", [...rows, hinted("subagent")])).toBe("context:hint:r1:1");
  });
});
