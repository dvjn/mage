// How much of each space reaches each person, and since when they follow its new threads. Times are
// the database's and compared there, never brought out and written back.

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import type { Db } from "@/server/platform/db/index.ts";
import { thread } from "@/server/journal/thread/schema.ts";
import type { Level, SpaceLevel } from "@/shared/space-level.ts";

import { spaceLevel, threadFollow } from "./schema.ts";

// What a person's levels make of threads: those in a space they muted, and those new to them, a
// thread started in a space since they chose all there.
export interface LevelStanding {
  muted: Set<string>;
  asNew: Set<string>;
}

export interface SpaceLevelStore {
  // The user's level in the space; followed, new threads not followed, when they chose none.
  get(userId: string, spaceId: string): Promise<SpaceLevel>;
  // What the user's levels make of each of the threads named, in one read.
  standing(userId: string, threadIds: readonly string[]): Promise<LevelStanding>;
  // Changes what is given: the level's time only when it changes, and following new threads from
  // now only when it turns on. Turning it off keeps following the threads it followed.
  set(
    userId: string,
    spaceId: string,
    change: { level?: Level | undefined; followNew?: boolean | undefined },
  ): Promise<SpaceLevel>;
}

const shown = sql<boolean>`${spaceLevel.followNewAt} is not null`;

export function createSpaceLevelStore(db: Db): SpaceLevelStore {
  return {
    async get(userId, spaceId) {
      const row = (
        await db
          .select({ level: spaceLevel.level, followNew: shown })
          .from(spaceLevel)
          .where(and(eq(spaceLevel.userId, userId), eq(spaceLevel.spaceId, spaceId)))
      )[0];
      return row ?? { level: "followed", followNew: false };
    },

    async standing(userId, threadIds) {
      const standing: LevelStanding = { muted: new Set(), asNew: new Set() };
      if (threadIds.length === 0) return standing;
      const rows = await db
        .select({
          id: thread.id,
          muted: sql<boolean>`${spaceLevel.level} = 'mute'`,
          // As the lists' SQL says it; a subagent's thread is never new on its own.
          asNew: sql<boolean>`${spaceLevel.level} = 'all' and ${thread.rootThreadId} is null
                               and ${thread.createdAt} >= ${spaceLevel.levelAt}`,
        })
        .from(thread)
        .innerJoin(
          spaceLevel,
          and(eq(spaceLevel.userId, userId), eq(spaceLevel.spaceId, thread.spaceId)),
        )
        .where(inArray(thread.id, [...threadIds]));
      for (const row of rows) {
        if (row.muted) standing.muted.add(row.id);
        if (row.asNew) standing.asNew.add(row.id);
      }
      return standing;
    },

    async set(userId, spaceId, { level, followNew }) {
      return db.transaction(async (tx) => {
        const mine = and(eq(spaceLevel.userId, userId), eq(spaceLevel.spaceId, spaceId));
        if (followNew === false) {
          // What it followed stays followed, from the time it holds.
          await tx
            .insert(threadFollow)
            .select(
              tx
                .select({
                  userId: sql`${userId}`.as("user_id"),
                  threadId: thread.id,
                  following: sql`true`.as("following"),
                  changedAt: sql`now()`.as("changed_at"),
                })
                .from(thread)
                .innerJoin(spaceLevel, mine)
                .where(
                  and(
                    eq(thread.spaceId, spaceId),
                    isNull(thread.rootThreadId),
                    sql`${thread.createdAt} >= ${spaceLevel.followNewAt}`,
                  ),
                ),
            )
            .onConflictDoNothing();
        }
        return (
          await tx
            .insert(spaceLevel)
            .values({
              userId,
              spaceId,
              level: level ?? "followed",
              levelAt: sql`now()`,
              followNewAt: followNew ? sql`now()` : null,
            })
            .onConflictDoUpdate({
              target: [spaceLevel.userId, spaceLevel.spaceId],
              set: {
                ...(level && {
                  level,
                  levelAt: sql`case when ${spaceLevel.level} = excluded.level
                                    then ${spaceLevel.levelAt} else excluded.level_at end`,
                }),
                followNewAt:
                  followNew === undefined
                    ? sql`${spaceLevel.followNewAt}`
                    : followNew
                      ? sql`coalesce(${spaceLevel.followNewAt}, excluded.follow_new_at)`
                      : null,
              },
            })
            .returning({ level: spaceLevel.level, followNew: shown })
        )[0]!;
      });
    },
  };
}
