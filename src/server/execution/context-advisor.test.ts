import { describe, expect, it } from "vite-plus/test";

import { tokensLabel } from "@/shared/tokens.ts";

import { shownContext, thresholdNotice } from "./context-advisor.ts";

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
