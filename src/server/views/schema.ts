// The tables of what people have seen and follow: how far into each thread, when they last saw each
// kind of a thread's activity, which threads they follow, and how much of each space reaches them.

import { boolean, pgTable, text, integer, primaryKey } from "drizzle-orm/pg-core";

import { at } from "@/server/platform/db/columns.ts";
import { user } from "@/server/tenancy/orgs/schema.ts";
import { space } from "@/server/tenancy/spaces/schema.ts";
import { thread } from "@/server/journal/thread/schema.ts";

// How far into a thread a person has seen: the seq of the newest event they saw there, and when.
export const threadRead = pgTable(
  "thread_read",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    lastSeenSeq: integer("last_seen_seq").notNull(),
    seenAt: at("seen_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.threadId] })],
);

// When a person last saw a kind of a thread's activity, so what ended before then no longer shows to
// them.
export const threadActivitySeen = pgTable(
  "thread_activity_seen",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    seenAt: at("seen_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.threadId, table.kind] })],
);

// Whether a person follows a thread, which decides whether what happens in it needs them or is new
// to them, and when that last changed. Kept once they stop following, so a later automatic follow
// can tell a thread they left from one they never followed. Always a thread's root: a subagent's
// thread goes by the thread whose agent started it.
export const threadFollow = pgTable(
  "thread_follow",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    following: boolean("following").notNull(),
    changedAt: at("changed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.threadId] })],
);

// How much of a space reaches a person: every new thread (all), only the threads they follow
// (followed), or nothing (mute); when that was last chosen, as all counts the threads created from
// then; and since when they follow every new thread in it, null while they don't. No row means
// followed, with new threads not followed.
export const spaceLevel = pgTable(
  "space_level",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => space.id, { onDelete: "cascade" }),
    level: text("level", { enum: ["all", "followed", "mute"] }).notNull(),
    levelAt: at("level_at").notNull(),
    followNewAt: at("follow_new_at"),
  },
  (table) => [primaryKey({ columns: [table.userId, table.spaceId] })],
);
