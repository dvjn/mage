import { and, eq, inArray, isNotNull } from "drizzle-orm";

import { TOOL_OFF } from "@/shared/tools.ts";
import type { Db } from "@/server/platform/db/index.ts";
import {
  type OrgAndSpace,
  type SettingScope,
  type SpaceScope,
  scopedOn,
  splitScoped,
} from "@/server/tenancy/spaces/index.ts";

import type { ToolSettingStore } from "./registry.ts";
import { toolSetting, toolsetOption, toolsetSetting } from "./schema.ts";

function assignmentOf(policyId: string | null) {
  return policyId ?? TOOL_OFF;
}

function policyIdOf(assignment: string) {
  return assignment === TOOL_OFF ? null : assignment;
}

// Rows of the org and the space read together, as the maps a scope's own read gives.
function bothOf<Row extends { spaceId: string | null }, T>(
  rows: readonly Row[],
  mapOf: (rows: readonly Row[]) => T,
): OrgAndSpace<T> {
  const { org, space } = splitScoped(rows);
  return { org: mapOf(org), space: mapOf(space) };
}

function toolsetMapOf(rows: readonly { toolsetId: string; enabled: boolean }[]) {
  return new Map(rows.map((row) => [row.toolsetId, row.enabled]));
}

// Options by toolset, then option.
function optionMapOf(rows: readonly { toolsetId: string; option: string; enabled: boolean }[]) {
  const found = new Map<string, Map<string, boolean>>();
  for (const row of rows) {
    const set = found.get(row.toolsetId) ?? new Map<string, boolean>();
    set.set(row.option, row.enabled);
    found.set(row.toolsetId, set);
  }
  return found;
}

function toolMapOf(rows: readonly { toolId: string; policyId: string | null }[]) {
  return new Map(rows.map((row) => [row.toolId, assignmentOf(row.policyId)]));
}

const tools = scopedOn(toolSetting);
const toolsets = scopedOn(toolsetSetting);
const options = scopedOn(toolsetOption);

export function createToolSettingStore(db: Db): ToolSettingStore {
  async function toolsetsIn(scope: SettingScope) {
    return toolsetMapOf(await db.select().from(toolsetSetting).where(toolsets.at(scope)));
  }

  async function setToolsetIn(scope: SettingScope, toolsetId: string, enabled: boolean) {
    await db
      .insert(toolsetSetting)
      .values({ ...toolsets.of(scope), toolsetId, enabled })
      .onConflictDoUpdate({
        ...toolsets.conflict(scope, toolsetSetting.toolsetId),
        set: { enabled },
      });
  }

  async function optionsIn(scope: SettingScope) {
    return optionMapOf(await db.select().from(toolsetOption).where(options.at(scope)));
  }

  async function setOptionIn(
    scope: SettingScope,
    toolsetId: string,
    option: string,
    enabled: boolean,
  ) {
    await db
      .insert(toolsetOption)
      .values({ ...options.of(scope), toolsetId, option, enabled })
      .onConflictDoUpdate({
        ...options.conflict(scope, toolsetOption.toolsetId, toolsetOption.option),
        set: { enabled },
      });
  }

  async function toolsIn(scope: SettingScope) {
    const rows = await db
      .select({ toolId: toolSetting.toolId, policyId: toolSetting.policyId })
      .from(toolSetting)
      .where(tools.at(scope));
    return toolMapOf(rows);
  }

  async function setToolsIn(
    scope: SettingScope,
    toolIds: readonly string[],
    assignment: string | null,
  ) {
    if (toolIds.length === 0) return;
    if (assignment === null) {
      await db
        .delete(toolSetting)
        .where(and(tools.at(scope), inArray(toolSetting.toolId, [...toolIds])));
      return;
    }
    const policyId = policyIdOf(assignment);
    await db
      .insert(toolSetting)
      .values(toolIds.map((toolId) => ({ ...tools.of(scope), toolId, policyId })))
      .onConflictDoUpdate({ ...tools.conflict(scope, toolSetting.toolId), set: { policyId } });
  }

  return {
    toolsetsInOrg: async (orgId) => toolsetsIn({ orgId }),
    setToolsetInOrg: async (orgId, ...setting) => setToolsetIn({ orgId }, ...setting),
    toolsetsAt: async (scope: SpaceScope) =>
      bothOf(await db.select().from(toolsetSetting).where(toolsets.within(scope)), toolsetMapOf),
    setToolsetInSpace: async (spaceId, ...setting) => setToolsetIn({ spaceId }, ...setting),

    optionsInOrg: async (orgId) => optionsIn({ orgId }),
    setOptionInOrg: async (orgId, ...setting) => setOptionIn({ orgId }, ...setting),
    optionsAt: async (scope: SpaceScope) =>
      bothOf(await db.select().from(toolsetOption).where(options.within(scope)), optionMapOf),
    setOptionInSpace: async (spaceId, ...setting) => setOptionIn({ spaceId }, ...setting),

    inOrg: async (orgId) => toolsIn({ orgId }),
    setInOrg: async (orgId, ...setting) => setToolsIn({ orgId }, ...setting),
    async toolsAt(scope: SpaceScope) {
      const rows = await db
        .select({
          spaceId: toolSetting.spaceId,
          toolId: toolSetting.toolId,
          policyId: toolSetting.policyId,
        })
        .from(toolSetting)
        .where(tools.within(scope));
      return bothOf(rows, toolMapOf);
    },
    setInSpace: async (spaceId, ...setting) => setToolsIn({ spaceId }, ...setting),

    async policyUses(orgId) {
      return (
        await db
          .select({
            spaceId: toolSetting.spaceId,
            toolId: toolSetting.toolId,
            policyId: toolSetting.policyId,
          })
          .from(toolSetting)
          .where(and(eq(toolSetting.organizationId, orgId), isNotNull(toolSetting.policyId)))
      ).map((row) => ({ ...row, policyId: row.policyId! }));
    },
  };
}
