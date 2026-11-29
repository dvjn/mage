// Where files' bytes are kept: an object store behind a port, reached over the S3 API with signed
// requests. The bucket's URL names where it is, so any S3-compatible service works, path-style or
// virtual-hosted alike.

import { AwsClient } from "aws4fetch";

import type { StorageConfig } from "@/server/platform/kernel/config.ts";

// Bytes over their own buffer, as requests and responses take them.
export type Bytes = Uint8Array<ArrayBuffer>;

export interface ObjectStorage {
  put(key: string, bytes: Bytes, mediaType: string): Promise<void>;
  // Null when the object is gone.
  get(key: string): Promise<Bytes | null>;
  // An object already gone is fine.
  remove(key: string): Promise<void>;
}

export function createS3Storage(
  config: StorageConfig,
  fetchFn: typeof fetch = fetch,
): ObjectStorage {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: config.region,
  });
  const urlOf = (key: string) => `${config.url}/${key}`;
  async function send(key: string, init: RequestInit) {
    const signed = await client.sign(urlOf(key), init);
    return fetchFn(signed);
  }
  async function failed(res: Response, what: string): Promise<never> {
    const body = await res.text().catch(() => "");
    throw new Error(`Storage ${what} failed with ${res.status}: ${body.slice(0, 200)}`);
  }
  return {
    async put(key, bytes, mediaType) {
      const res = await send(key, {
        method: "PUT",
        body: bytes,
        headers: { "Content-Type": mediaType },
      });
      if (!res.ok) await failed(res, "put");
      await res.body?.cancel();
    },
    async get(key) {
      const res = await send(key, { method: "GET" });
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) await failed(res, "get");
      return new Uint8Array(await res.arrayBuffer());
    },
    async remove(key) {
      const res = await send(key, { method: "DELETE" });
      if (!res.ok && res.status !== 404) await failed(res, "remove");
      await res.body?.cancel();
    },
  };
}
