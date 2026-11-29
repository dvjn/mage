// Which threads each person follows: only what happens in a thread they follow needs them or is new
// to them. They follow or stop following it themselves, and sending a message there follows it. A
// subagent's thread goes by the thread whose agent started it.

import { ServiceError } from "@/server/platform/kernel/errors.ts";
import type { Signals } from "@/server/platform/sync/signals.ts";
import type { Reader as AccessReader } from "@/server/policy/access/index.ts";

import type { ThreadFollowStore } from "./follow-store.ts";

export interface FollowsOptions {
  store: ThreadFollowStore;
  signals: Pick<Signals, "changed">;
}

export type Follows = ReturnType<typeof createFollows>;

export function createFollows(options: FollowsOptions) {
  const { store, signals } = options;
  return {
    // Those of the threads named the person follows; following every new thread of a space holds
    // for all but `unlevelled`, those shared with them.
    of: async (userId: string, threadIds: string[], unlevelled: readonly string[] = []) =>
      store.of(userId, threadIds, unlevelled),

    // Records whether the reader follows the thread, and tells their feeds when that changed. An
    // archived space has no new activity to follow, but its threads can still be let go of.
    async set(reader: Pick<AccessReader, "principal" | "thread" | "space">, following: boolean) {
      const { principal, thread } = reader;
      if (following && reader.space?.archived) {
        throw new ServiceError(403, "This space is archived");
      }
      if (await store.set(principal.userId, thread.id, following)) {
        signals.changed({ threadId: thread.id, follow: { userId: principal.userId } });
      }
      return { following };
    },

    // The author of a post follows its thread, in the write that stores it, which tells their feeds.
    posted: async (post: { by: string; threadId: string }) => {
      await store.set(post.by, post.threadId, true);
    },
  };
}
