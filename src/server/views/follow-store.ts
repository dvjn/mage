// Which threads each person follows, kept on each thread's root: by their own choice, or when they
// made none, as one started while they followed every new thread in its space.

import { sql } from "drizzle-orm";

import type { Db } from "@/server/platform/db/index.ts";
import { thread } from "@/server/journal/thread/schema.ts";

import { spaceLevel, threadFollow } from "./schema.ts";

export interface ThreadFollowStore {
  // Those of the threads named whose root the user follows, by choice or as a new thread, except
  // as a new thread for those `unlevelled`.
  of(userId: string, threadIds: string[], unlevelled?: readonly string[]): Promise<Set<string>>;
  // Records whether the user follows the thread's root, by the database's clock, which the list
  // feed asks what changed since by; returns whether that changed.
  set(userId: string, threadId: string, following: boolean): Promise<boolean>;
}

export function createThreadFollowStore(db: Db): ThreadFollowStore {
  const rootOf = (threadId: string) =>
    sql`(select coalesce(${thread.rootThreadId}, ${thread.id}) from ${thread}
          where ${thread.id} = ${threadId})`;
  return {
    async of(userId, threadIds, unlevelled = []) {
      if (threadIds.length === 0) return new Set();
      const list = (ids: readonly string[]) =>
        sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        );
      const shared = unlevelled.length > 0 ? sql`and t.id not in (${list(unlevelled)})` : sql``;
      const rows = await db.execute<{ id: string }>(sql`
        select t.id from ${thread} t
          join ${thread} r on r.id = coalesce(t.root_thread_id, t.id)
          left join ${threadFollow} tf on tf.user_id = ${userId} and tf.thread_id = r.id
          left join ${spaceLevel} sl on sl.user_id = ${userId} and sl.space_id = r.space_id
         where t.id in (${list(threadIds)})
           and coalesce(tf.following,
                        sl.follow_new_at is not null and r.created_at >= sl.follow_new_at
                          ${shared},
                        false)`);
      return new Set(rows.rows.map((row) => row.id));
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
