// The people who act in threads, as the journal's reads take them in: a user's name, handle and
// whether they have left the org, as SQL over the rows the journal reads, so each read stays one
// statement.

import { eq, sql } from "drizzle-orm";

import type { People } from "@/server/journal/thread/index.ts";
import type { Db } from "@/server/platform/db/index.ts";
import { space } from "@/server/tenancy/spaces/schema.ts";

import { orgFormerMember, user, userHandle } from "./schema.ts";

export function createPeople(db: Db): People {
  return {
    nameOf: (userId) =>
      sql<string | null>`(select ${user.name} from ${user} where ${user.id} = ${userId})`,
    handleOf: (userId) =>
      sql<
        string | null
      >`(select ${userHandle.handle} from ${userHandle} where ${userHandle.userId} = ${userId})`,
    formerIn: (userId, spaceId) =>
      sql<boolean>`exists (select 1 from ${orgFormerMember}
                            join ${space} on ${space.organizationId} = ${orgFormerMember.organizationId}
                           where ${space.id} = ${spaceId} and ${orgFormerMember.userId} = ${userId})`,
    async person(userId) {
      return (
        (
          await db
            .select({ name: user.name, handle: userHandle.handle })
            .from(user)
            .leftJoin(userHandle, eq(userHandle.userId, user.id))
            .where(eq(user.id, userId))
            .limit(1)
        )[0] ?? null
      );
    },
  };
}
