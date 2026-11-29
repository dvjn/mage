import { describe, expect, test } from "vite-plus/test";

import { serialByKey } from "./async.ts";

describe("work by key", () => {
  test("under one key runs one at a time, in order, even after a failure", async () => {
    const serial = serialByKey();
    const seen: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = serial("a", async () => {
      seen.push("first starts");
      await held;
      seen.push("first ends");
      throw new Error("first failed");
    });
    const second = serial("a", async () => {
      seen.push("second");
      return 2;
    });
    const other = serial("b", async () => {
      seen.push("other");
      return 3;
    });
    expect(await other).toBe(3);
    expect(seen).toEqual(["first starts", "other"]);
    release();
    await expect(first).rejects.toThrow("first failed");
    expect(await second).toBe(2);
    expect(seen).toEqual(["first starts", "other", "first ends", "second"]);
  });
});
