// Files people attach to what they post. A file is uploaded first, its kind read from its bytes and
// its bytes kept in object storage, then attached to a thread by the post that names it, in that
// post's write. A thread's copies hold the same files. Anyone who may read a thread may read the
// files it holds. Images a thread produces, in a model's reply or a tool's result, are kept the same
// way with no one as their uploader, and held by the write that records them. Files no thread holds
// are swept once a day old: those uploaded and never sent, those kept for a write that failed, and
// those whose threads are gone. Without storage, files are off.

import { ulid } from "ulid";

import type { ThreadGate } from "@/server/tenancy/scopes/index.ts";
import { ServiceError } from "@/server/platform/kernel/errors.ts";
import type { Logger } from "@/server/platform/kernel/logger.ts";
import type { Principal } from "@/server/platform/identity.ts";
import {
  type FilePart,
  type FileSummary,
  MAX_FILE_BYTES,
  MAX_FILES_PER_MESSAGE,
  mediaTypeOf,
} from "@/shared/files.ts";

import type { Bytes, ObjectStorage } from "./storage.ts";

export interface FileRecord {
  id: string;
  uploadedBy: string | null;
  mediaType: string;
  name: string | null;
  size: number;
  createdAt: Date;
}

export interface FileStore {
  insert(records: readonly Omit<FileRecord, "createdAt">[]): Promise<void>;
  // The files with these ids, each with whether a thread holds it.
  withLinks(ids: readonly string[]): Promise<(FileRecord & { linked: boolean })[]>;
  // Has the thread hold the files; those it holds already stay.
  link(threadId: string, ids: readonly string[]): Promise<void>;
  // The file when the thread holds it.
  linked(threadId: string, fileId: string): Promise<FileRecord | null>;
  // Files no thread holds, made before the moment, oldest first.
  unattachedBefore(before: Date, limit: number): Promise<string[]>;
  // Deletes the file's record unless a thread holds it; answers whether it did.
  remove(id: string): Promise<boolean>;
}

export interface FilesOptions {
  store: FileStore;
  // Null turns files off.
  storage: ObjectStorage | null;
  access: Pick<ThreadGate, "require">;
  logger: Pick<Logger, "warn">;
  now?: () => Date;
}

export type Files = ReturnType<typeof createFiles>;

// How long a file no thread holds is kept.
const UNATTACHED_MS = 24 * 60 * 60 * 1000;
const SWEEP_BATCH = 100;

const keyOf = (id: string) => `files/${id}`;

// A file's bytes as the storage keeps them, null when they are gone or there is no storage; for
// the model reading the thread that holds the file, with no check of who reads.
export function fileBytes(storage: ObjectStorage | null) {
  return async (id: string) => (storage ? storage.get(keyOf(id)) : null);
}

function partOf(record: FileRecord): FilePart {
  return {
    type: "file",
    fileId: record.id,
    mediaType: record.mediaType,
    ...(record.name && { name: record.name }),
    size: record.size,
  };
}

// A new file's record for the bytes, when they are an image taken; its name trimmed, none when blank.
function recordOf(bytes: Bytes, name: string | undefined, uploadedBy: string | null) {
  const mediaType = mediaTypeOf(bytes);
  if (!mediaType) return null;
  const named = name?.trim().slice(0, 255) || null;
  return { id: ulid(), uploadedBy, mediaType, name: named, size: bytes.length };
}

export function createFiles(options: FilesOptions) {
  const { store, storage, access, logger } = options;
  const now = options.now ?? (() => new Date());

  function on() {
    if (!storage) throw new ServiceError(404, "Attaching files is off");
    return storage;
  }

  return {
    enabled: storage !== null,

    // Keeps the bytes as a file of the person's, when they are an image taken and not too large.
    async upload(
      principal: Pick<Principal, "userId">,
      bytes: Bytes,
      name?: string,
    ): Promise<FileSummary> {
      const storage = on();
      if (bytes.length > MAX_FILE_BYTES) throw new ServiceError(413, "The file is too large");
      const record = recordOf(bytes, name, principal.userId);
      if (!record) throw new ServiceError(415, "Only PNG, JPEG and WebP images");
      // The record first: one whose bytes were never stored is swept, bytes with no record never are.
      await store.insert([record]);
      await storage.put(keyOf(record.id), bytes, record.mediaType);
      const { id, mediaType, name: named, size } = record;
      return { id, mediaType, ...(named && { name: named }), size };
    },

    // Keeps bytes something in a thread produced; answers the parts in the order given, leaving out
    // what is not a taken image, is too large or cannot be stored, and all past the most one message
    // carries. Never throws for those. The write that records them has the thread hold them.
    async keep(items: readonly { data: Bytes; name?: string }[]): Promise<FilePart[]> {
      if (!storage || items.length === 0) return [];
      const taken = items
        .filter((item) => item.data.length <= MAX_FILE_BYTES)
        .flatMap((item) => {
          const record = recordOf(item.data, item.name, null);
          return record ? [{ data: item.data, record }] : [];
        })
        .slice(0, MAX_FILES_PER_MESSAGE);
      if (taken.length === 0) return [];
      // Records first, as for an upload: those whose bytes are not stored are swept.
      try {
        await store.insert(taken.map(({ record }) => record));
      } catch (err) {
        logger.warn({ err }, "produced files not recorded");
        return [];
      }
      const stored = await Promise.all(
        taken.map(async ({ data, record }) => {
          try {
            await storage.put(keyOf(record.id), data, record.mediaType);
            return record;
          } catch (err) {
            logger.warn({ err, key: keyOf(record.id) }, "produced file not stored");
            return null;
          }
        }),
      );
      const kept = stored.filter((record) => record !== null);
      return kept.map((record) => partOf({ ...record, createdAt: now() }));
    },

    // Has the thread hold the person's files, none of which any thread holds yet, inside the write
    // of the post that names them; answers them as the post names them, in the order given.
    async attach(threadId: string, userId: string, ids: readonly string[]): Promise<FilePart[]> {
      if (ids.length === 0) return [];
      on();
      const unique = [...new Set(ids)];
      const found = new Map((await store.withLinks(unique)).map((record) => [record.id, record]));
      const parts = unique.map((id) => {
        const record = found.get(id);
        if (!record || record.uploadedBy !== userId || record.linked) {
          throw new ServiceError(400, "A file was not found");
        }
        return partOf(record);
      });
      await store.link(threadId, unique);
      return parts;
    },

    // Has a copy of a thread hold the files its copied events name.
    async link(threadId: string, ids: readonly string[]) {
      await store.link(threadId, [...new Set(ids)]);
    },

    // A file the thread holds, for someone who may read the thread.
    async read(principal: Principal, threadId: string, fileId: string) {
      const storage = on();
      await access.require(principal, threadId, "read");
      const record = await store.linked(threadId, fileId);
      if (!record) throw new ServiceError(404, "File not found");
      const bytes = await storage.get(keyOf(record.id));
      if (!bytes) throw new ServiceError(404, "File not found");
      return { bytes, mediaType: record.mediaType, name: record.name };
    },

    // A file's bytes, for the model reading the thread that holds it; null when they are gone.
    bytes: fileBytes(storage),

    // Deletes files no thread has held for a day, their bytes after their records. Bytes that
    // cannot be removed then are left behind, named in the log.
    async sweep(at = now()) {
      if (!storage) return 0;
      const before = new Date(at.getTime() - UNATTACHED_MS);
      let removed = 0;
      for (;;) {
        const ids = await store.unattachedBefore(before, SWEEP_BATCH);
        for (const id of ids) {
          if (!(await store.remove(id))) continue;
          removed += 1;
          try {
            await storage.remove(keyOf(id));
          } catch (err) {
            logger.warn({ err, key: keyOf(id) }, "file bytes left in storage");
          }
        }
        if (ids.length < SWEEP_BATCH) return removed;
      }
    },
  };
}
