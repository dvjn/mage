import { describe, expect, it } from "vite-plus/test";

import { splitScoped } from "./scope.ts";

describe("splitScoped", () => {
  it("tells the org's own rows from the space's, keeping their order", () => {
    const rows = [
      { spaceId: "s1", key: "a" },
      { spaceId: null, key: "b" },
      { spaceId: "s1", key: "c" },
      { spaceId: null, key: "d" },
    ];
    expect(splitScoped(rows)).toEqual({
      org: [rows[1], rows[3]],
      space: [rows[0], rows[2]],
    });
    expect(splitScoped([])).toEqual({ org: [], space: [] });
  });
});
