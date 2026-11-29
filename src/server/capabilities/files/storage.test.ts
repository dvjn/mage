import { describe, expect, it } from "vite-plus/test";

import { storageStandIn } from "../../../../mock/storage.ts";
import { createS3Storage } from "./storage.ts";

const config = {
  url: "http://storage.test/bucket",
  region: "us-east-1",
  accessKeyId: "test-key",
  secretAccessKey: "test-secret",
};
const standIn = storageStandIn({ accessKeyId: config.accessKeyId });
const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) =>
  standIn(new Request(input, init))) as typeof fetch;

describe("createS3Storage", () => {
  it("puts, gets and removes objects with signed requests", async () => {
    const storage = createS3Storage(config, fetchFn);
    await storage.put("files/a", new Uint8Array([1, 2, 3]), "image/png");
    expect(await storage.get("files/a")).toEqual(new Uint8Array([1, 2, 3]));
    expect(await storage.get("files/missing")).toBeNull();
    await storage.remove("files/a");
    await storage.remove("files/a");
    expect(await storage.get("files/a")).toBeNull();
  });

  it("fails when the store refuses its key", async () => {
    const storage = createS3Storage({ ...config, accessKeyId: "other" }, fetchFn);
    await expect(storage.put("files/a", new Uint8Array([1]), "image/png")).rejects.toThrow(/403/);
  });
});
