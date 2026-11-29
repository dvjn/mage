// How much of a space reaches a person: every new thread in it is new to them (all), only what
// happens in threads they follow is (followed, without a choice), or nothing is (mute). Apart from
// that, they may follow every thread started in it while they choose to. Everyone in a space that
// is not archived chooses their own.

import type { Principal } from "@/server/platform/identity.ts";
import type { Spaces } from "@/server/tenancy/spaces/index.ts";
import type { SpaceLevel } from "@/shared/space-level.ts";

import type { SpaceLevelStore } from "./level-store.ts";

export interface LevelsOptions {
  store: SpaceLevelStore;
  spaces: Pick<Spaces, "require">;
}

export type Levels = ReturnType<typeof createLevels>;

export function createLevels(options: LevelsOptions) {
  const { store, spaces } = options;
  return {
    // What the person's levels make of each of the threads named.
    standing: async (userId: string, threadIds: readonly string[]) =>
      store.standing(userId, threadIds),

    async get(principal: Principal, spaceId: string): Promise<SpaceLevel> {
      await spaces.require(principal, spaceId, "hear");
      return store.get(principal.userId, spaceId);
    },

    async set(principal: Principal, spaceId: string, change: Partial<SpaceLevel>) {
      await spaces.require(principal, spaceId, "hear");
      return store.set(principal.userId, spaceId, change);
    },
  };
}
