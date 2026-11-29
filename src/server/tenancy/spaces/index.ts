// Spaces, as other subsystems reach them: the service and store, a member's role and what it
// allows, and the columns and conditions of settings kept per org and per space.

export { scopeColumns, scopeIndexes, scopedOn, splitScoped } from "./scope.ts";
export type { OrgAndSpace, SettingScope, SpaceScope } from "./scope.ts";
export { agentNameFrom, agentNameIn, archivedFrom, createSpaces } from "./service.ts";
export type { Space, SpaceAction, SpaceRole, SpaceStore, Spaces } from "./service.ts";
export type { ClearHosts } from "./ports.ts";
export { createSpaceStore } from "./store.ts";
