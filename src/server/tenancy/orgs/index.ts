// Orgs, as other subsystems reach them: sign-in and the identity it gives, the directory of
// people, groups and their roles, invites, and the settings an org keeps for all its spaces.

export { createAuth, createIdentity } from "./auth.ts";
export { createDirectory } from "./directory-store.ts";
export type { Directory, Org } from "./directory.ts";
export { createGroups } from "./groups.ts";
export type { Groups } from "./groups.ts";
export { createOrgInviteStore } from "./invite-store.ts";
export { createPeople } from "./people.ts";
export { createOrgs } from "./service.ts";
export type { OrgSettingStore, OrgSettings, Orgs } from "./service.ts";
export { createOrgSettingStore } from "./setting-store.ts";
