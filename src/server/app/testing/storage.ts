// Object storage kept in the process, for the tests of what keeps files.

import type { Bytes, ObjectStorage } from "@/server/capabilities/files/index.ts";

export function memoryStorage(): ObjectStorage & { objects: Map<string, Bytes> } {
  const objects = new Map<string, Bytes>();
  return {
    objects,
    async put(key, bytes) {
      objects.set(key, bytes.slice());
    },
    async get(key) {
      return objects.get(key)?.slice() ?? null;
    },
    async remove(key) {
      objects.delete(key);
    },
  };
}
