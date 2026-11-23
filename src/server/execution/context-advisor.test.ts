import { describe, expect, it } from "vite-plus/test";

import { tokensLabel } from "@/shared/tokens.ts";

import { shownContext } from "./context-advisor.ts";

describe("shownContext", () => {
  const at = (used: number) => shownContext({ used, window: 200_000 }, true, true);

  it("tells the tokens free and the share used", () => {
    expect(at(150_000)).toEqual({
      used: 150_000,
      window: 200_000,
      free: 50_000,
      percent: 75,
      level: "warning",
      compact: true,
    });
  });

  it("warns from 75% and is critical from 90%", () => {
    expect(at(98_000)?.level).toBe("ok");
    expect(at(100_000)?.level).toBe("ok");
    expect(at(149_999)?.level).toBe("ok");
    expect(at(150_000)?.level).toBe("warning");
    expect(at(179_999)?.level).toBe("warning");
    expect(at(180_000)?.level).toBe("critical");
  });

  it("never has less than nothing free", () => {
    expect(at(250_000)).toMatchObject({ free: 0, percent: 100, level: "critical" });
  });

  it("lets the reader compact only when they may post and there is something to compact", () => {
    expect(shownContext({ used: 1, window: 2 }, false, true)?.compact).toBe(false);
    expect(shownContext({ used: 1, window: 2 }, true, false)?.compact).toBe(false);
  });

  it("is nothing while the context is not known", () => {
    expect(shownContext(null, true, true)).toBeNull();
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
