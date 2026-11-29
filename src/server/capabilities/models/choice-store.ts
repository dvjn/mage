import { inArray } from "drizzle-orm";

import type { Db } from "@/server/platform/db/index.ts";

import type { ModelChoice, ModelChoiceStore } from "./service.ts";
import { connectionModel } from "./schema.ts";

export function createModelChoiceStore(db: Db): ModelChoiceStore {
  return {
    async sync(lists, now) {
      const values = lists.flatMap(({ connectionId, modelIds, enableNew }) =>
        modelIds.map((modelId) => ({
          connectionId,
          modelId,
          enabled: enableNew,
          firstSeenAt: now,
        })),
      );
      if (values.length > 0) await db.insert(connectionModel).values(values).onConflictDoNothing();
      const chosen = new Map(
        lists.map(({ connectionId }) => [connectionId, new Map<string, ModelChoice>()]),
      );
      if (lists.length === 0) return chosen;
      const rows = await db
        .select({
          connectionId: connectionModel.connectionId,
          modelId: connectionModel.modelId,
          enabled: connectionModel.enabled,
          firstSeenAt: connectionModel.firstSeenAt,
        })
        .from(connectionModel)
        .where(
          inArray(
            connectionModel.connectionId,
            lists.map(({ connectionId }) => connectionId),
          ),
        );
      for (const { connectionId, modelId, ...choice } of rows) {
        chosen.get(connectionId)?.set(modelId, choice);
      }
      return chosen;
    },

    async set(connectionId, modelIds, enabled, now) {
      if (modelIds.length === 0) return;
      await db
        .insert(connectionModel)
        .values(modelIds.map((modelId) => ({ connectionId, modelId, enabled, firstSeenAt: now })))
        .onConflictDoUpdate({
          target: [connectionModel.connectionId, connectionModel.modelId],
          set: { enabled },
        });
    },
  };
}
