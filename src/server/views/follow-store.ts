// Which threads each person follows, kept on each thread's root.

import { and, eq, inArray, sql } from "drizzle-orm";

import type { Db } from "@/server/db/db.ts";
import { thread } from "@/server/threads/schema.ts";

import { threadFollow } from "./schema.ts";

export interface ThreadFollowStore {
  // Those of the threads named whose root the user follows.
  of(userId: string, threadIds: string[]): Promise<Set<string>>;
  // Records whether the user follows the thread's root, by the database's clock, which the list
  // feed asks what changed since by; returns whether that changed.
  set(userId: string, threadId: string, following: boolean): Promise<boolean>;
}

export function createThreadFollowStore(db: Db): ThreadFollowStore {
  const rootOf = (threadId: string) =>
    sql`(select coalesce(${thread.rootThreadId}, ${thread.id}) from ${thread}
          where ${thread.id} = ${threadId})`;
  return {
    async of(userId, threadIds) {
      if (threadIds.length === 0) return new Set();
      const rows = await db
        .select({ id: thread.id })
        .from(thread)
        .innerJoin(
          threadFollow,
          and(
            eq(threadFollow.userId, userId),
            eq(threadFollow.threadId, sql`coalesce(${thread.rootThreadId}, ${thread.id})`),
          ),
        )
        .where(and(inArray(thread.id, threadIds), eq(threadFollow.following, true)));
      return new Set(rows.map((row) => row.id));
    },

    async set(userId, threadId, following) {
      const rows = await db
        .insert(threadFollow)
        .values({ userId, threadId: rootOf(threadId), following, changedAt: sql`now()` })
        .onConflictDoUpdate({
          target: [threadFollow.userId, threadFollow.threadId],
          set: { following, changedAt: sql`excluded.changed_at` },
          setWhere: sql`${threadFollow.following} is distinct from excluded.following`,
        })
        .returning({ following: threadFollow.following });
      return rows.length > 0;
    },
  };
}
