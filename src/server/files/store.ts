import { and, eq, inArray, lt, notExists, sql } from "drizzle-orm";

import type { Db } from "@/server/db/db.ts";

import { file, threadFile } from "./schema.ts";
import type { FileRecord, FileStore } from "./service.ts";

// What Postgres answers a delete a link refuses: a restrict or a foreign key violation.
const REFUSED_BY_LINK = ["23001", "23503"];

// The Postgres error code of a failed statement, which the driver may wrap.
function codeOf(err: unknown): string | undefined {
  for (let at = err; at && typeof at === "object"; at = (at as { cause?: unknown }).cause) {
    const { code } = at as { code?: unknown };
    if (typeof code === "string") return code;
  }
  return undefined;
}

export function createFileStore(db: Db): FileStore {
  const columns = {
    id: file.id,
    uploadedBy: file.uploadedBy,
    mediaType: file.mediaType,
    name: file.name,
    size: file.size,
    createdAt: file.createdAt,
  };
  return {
    async insert(records) {
      if (records.length === 0) return;
      await db.insert(file).values([...records]);
    },

    async withLinks(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          ...columns,
          linked: sql<boolean>`exists (select 1 from ${threadFile} where ${threadFile.fileId} = ${file.id})`,
        })
        .from(file)
        .where(inArray(file.id, [...ids]));
      return rows.map(({ linked, ...record }) => ({ ...(record as FileRecord), linked }));
    },

    async link(threadId, ids) {
      if (ids.length === 0) return;
      await db
        .insert(threadFile)
        .values(ids.map((fileId) => ({ threadId, fileId })))
        .onConflictDoNothing();
    },

    async linked(threadId, fileId) {
      const row = (
        await db
          .select(columns)
          .from(file)
          .innerJoin(threadFile, eq(threadFile.fileId, file.id))
          .where(and(eq(threadFile.threadId, threadId), eq(file.id, fileId)))
          .limit(1)
      )[0];
      return (row as FileRecord | undefined) ?? null;
    },

    async unattachedBefore(before, limit) {
      const rows = await db
        .select({ id: file.id })
        .from(file)
        .where(
          and(
            lt(file.createdAt, before),
            notExists(
              db
                .select({ one: sql`1` })
                .from(threadFile)
                .where(eq(threadFile.fileId, file.id)),
            ),
          ),
        )
        .orderBy(file.createdAt)
        .limit(limit);
      return rows.map((row) => row.id);
    },

    async remove(id) {
      // A thread that came to hold it since it was found keeps it: the link refuses the delete.
      try {
        const gone = await db.delete(file).where(eq(file.id, id)).returning({ id: file.id });
        return gone.length > 0;
      } catch (err) {
        if (REFUSED_BY_LINK.includes(codeOf(err) ?? "")) return false;
        throw err;
      }
    },
  };
}
