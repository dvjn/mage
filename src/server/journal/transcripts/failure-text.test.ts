import { describe, expect, it } from "vite-plus/test";

import { failureSentence } from "./failure-text.ts";

describe("a failure's sentence", () => {
  it("names a provider it does not know once", () => {
    expect(failureSentence({ error: "", kind: "auth" })).toBe(
      "The provider sign-in no longer works. Reconnect it in Model providers.",
    );
    expect(failureSentence({ error: "", kind: "network" })).toBe("Couldn't reach the provider.");
  });

  it("names a known connection", () => {
    expect(failureSentence({ error: "", kind: "auth", connection: "claude" })).toBe(
      "The Claude sign-in no longer works. Reconnect it in Model providers.",
    );
  });
});
