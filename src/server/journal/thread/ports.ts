// What the thread store's reads take from the subsystems above the journal, as SQL over the rows
// they read, so that each read stays one statement. The app plugs in the subagents' parents and
// tenancy's people.

import type { SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

// The thread whose agent started a subagent's thread, on a thread's id; null for any other thread.
export type ParentOf = (threadId: PgColumn) => SQL<string | null>;

// The people who act in threads, each on a user's id: null for no one.
export interface People {
  nameOf(userId: SQL | PgColumn): SQL<string | null>;
  handleOf(userId: SQL | PgColumn): SQL<string | null>;
  // Whether the user has left the org that holds the space.
  formerIn(userId: SQL | PgColumn, spaceId: SQL | PgColumn): SQL<boolean>;
  // The user's name and handle; null once they are gone.
  person: (userId: string) => Promise<{ name: string; handle: string | null } | null>;
}

export interface ThreadJoins {
  parentOf: ParentOf;
  people: People;
}
