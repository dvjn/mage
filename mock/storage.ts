// A stand-in for an S3-compatible bucket: puts, gets, heads and deletes objects at any path, kept in
// memory or as files under a folder so they outlive restarts. It checks only that a request is
// signed with its access key, not the signature itself.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface StorageStandInOptions {
  accessKeyId: string;
  // Where objects are kept as files; in memory when not given.
  dir?: string;
}

export function storageStandIn(options: StorageStandInOptions) {
  const { accessKeyId, dir } = options;
  const memory = new Map<string, { bytes: Uint8Array<ArrayBuffer>; type: string }>();
  // An object's file and its media type's beside it, named from the path so no path escapes.
  const fileOf = (key: string) => path.join(dir!, encodeURIComponent(key));
  const store = {
    put(key: string, bytes: Uint8Array<ArrayBuffer>, type: string) {
      if (!dir) return void memory.set(key, { bytes, type });
      mkdirSync(dir, { recursive: true });
      writeFileSync(fileOf(key), bytes);
      writeFileSync(`${fileOf(key)}.type`, type);
    },
    get(key: string) {
      if (!dir) return memory.get(key) ?? null;
      try {
        return {
          bytes: new Uint8Array(readFileSync(fileOf(key))),
          type: readFileSync(`${fileOf(key)}.type`, "utf8"),
        };
      } catch {
        return null;
      }
    },
    remove(key: string) {
      if (!dir) return void memory.delete(key);
      rmSync(fileOf(key), { force: true });
      rmSync(`${fileOf(key)}.type`, { force: true });
    },
  };
  const signedBy = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/`;
  return async (req: Request): Promise<Response> => {
    if (!req.headers.get("Authorization")?.startsWith(signedBy)) {
      return new Response("<Error><Code>InvalidAccessKeyId</Code></Error>", { status: 403 });
    }
    const key = decodeURIComponent(new URL(req.url).pathname);
    switch (req.method) {
      case "PUT": {
        const type = req.headers.get("Content-Type") ?? "application/octet-stream";
        store.put(key, new Uint8Array(await req.arrayBuffer()), type);
        return new Response(null, { status: 200 });
      }
      case "GET":
      case "HEAD": {
        const found = store.get(key);
        if (!found) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
        const headers = { "Content-Type": found.type, "Content-Length": `${found.bytes.length}` };
        return new Response(req.method === "GET" ? found.bytes : null, { headers });
      }
      case "DELETE":
        store.remove(key);
        return new Response(null, { status: 204 });
      default:
        return new Response(null, { status: 405 });
    }
  };
}
