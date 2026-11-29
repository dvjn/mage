// An org's spaces as its people see them: listing, creating, renaming and deleting empty ones,
// setting the model and effort their new threads start with, who is in a shared space and with
// what role, and the one rule for what each person may do in a space. A person's role is the
// highest of the one given to them, those given to their groups and, in a shared space, the one
// given to everyone in the org. A team org's owners manage its shared spaces without a role there,
// but read their threads only once they give themselves one. A team org's members make a private
// space of their own when the org allows it; when they or the org's owners delete it, it goes to
// trash with its threads, seen only by whoever deleted it and the org's owners, who may restore it
// or delete it for good, and it is deleted for good after a while. While the org does not allow
// them, or while its person is not in the org, it is archived: hidden from everyone, read-only to
// its person, and the agent does not run there. Archived is worked out whenever it is asked, so
// allowing them again, or rejoining, restores it; only since when it is archived is kept, and a
// space archived for long enough is deleted.

import { ServiceError } from "@/server/platform/kernel/errors.ts";
import type { Hooks } from "@/server/platform/kernel/hooks.ts";
import type { Directory, Org } from "@/server/tenancy/orgs/directory.ts";
import type { OrgRole } from "@/server/platform/identity.ts";
import type { Principal } from "@/server/platform/identity.ts";
import type { OrgSettings, OrgSettingStore } from "@/server/tenancy/orgs/service.ts";
import type { ThreadStore } from "@/server/journal/thread/index.ts";
import { DEFAULT_AGENT_NAME } from "@/shared/orgs.ts";
import type { PageParams, Page } from "@/shared/paging.ts";
import {
  FIRST_SPACE_NAME,
  TRASH_DAYS,
  namedForPerson,
  type SpaceDefaultsChange,
  type SpaceMembers,
  spaceNameFor,
} from "@/shared/spaces.ts";
import type { Effort } from "@/shared/threads/thread.ts";
import { filterAsync, mapAsync } from "@/server/platform/kernel/async.ts";

// Owners manage the space; messagers and owners post; viewers only read.
export type SpaceRole = "owner" | "messager" | "viewer";

export type EveryoneRole = Exclude<SpaceRole, "owner">;

// Who a role is given to: a person, or every member of a group.
export interface Subject {
  kind: "user" | "group";
  id: string;
}

// A role given in a space, with the name of whom it is given to.
export interface Grant {
  subject: Subject;
  role: SpaceRole;
  name: string;
  // A person's email; null for a group.
  email: string | null;
  createdAt: Date;
}

export interface Space {
  id: string;
  orgId: string;
  kind: "personal" | "shared";
  name: string;
  // The space a personal org starts with; it can be renamed but not deleted.
  primary: boolean;
  // The model ref and reasoning effort its new threads start with; null takes the org's.
  defaultModel: string | null;
  defaultEffort: Effort | null;
  // What the agent of its threads goes by where people see it; null takes the org's.
  agentName: string | null;
  // The role everyone in the org has in a shared space; null for none.
  everyoneRole: EveryoneRole | null;
  // Null once the user who made it is gone.
  createdBy: string | null;
  // Since when a member's own space has been archived, as last noted; null while it is not.
  archivedAt: Date | null;
  // When it went to trash and by whom (null once they are gone); null while it is not in trash.
  trashedAt: Date | null;
  trashedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

// What the agent of the space's threads goes by: the space's name for it, else its org's, else the
// usual one.
export async function agentNameIn(
  settings: Pick<OrgSettingStore, "get">,
  space: Pick<Space, "orgId" | "agentName">,
) {
  return agentNameFrom(space, await settings.get(space.orgId));
}

// The same, given the org's settings.
export function agentNameFrom(
  space: Pick<Space, "agentName">,
  settings: Pick<OrgSettings, "agentName">,
) {
  return space.agentName ?? settings.agentName ?? DEFAULT_AGENT_NAME;
}

// Whether the space is a team org member's own private one.
export function memberSpaceIn(space: Pick<Space, "kind">, org: Pick<Org, "kind"> | null) {
  return space.kind === "personal" && org?.kind === "team";
}

// Whether the space is archived: a team org member's own space while the org does not allow them
// one, or while its person is not in the org. `creatorStays` is asked only when it matters.
export async function archivedFrom(
  space: Pick<Space, "kind" | "createdBy">,
  org: Pick<Org, "kind"> | null,
  settings: Pick<OrgSettings, "memberSpaces">,
  creatorStays: () => Promise<boolean>,
) {
  if (!memberSpaceIn(space, org)) return false;
  if (!settings.memberSpaces) return true;
  return !space.createdBy || !(await creatorStays());
}

// The same, with whether its person is still in the org already known.
export function archivedKnowing(
  space: Pick<Space, "kind" | "createdBy">,
  org: Pick<Org, "kind"> | null,
  settings: Pick<OrgSettings, "memberSpaces">,
  creatorStays: boolean,
) {
  if (!memberSpaceIn(space, org)) return false;
  if (!settings.memberSpaces) return true;
  return !space.createdBy || !creatorStays;
}

// What working out the standing and names of some spaces of one org needs, read once for all of
// them.
export interface Surroundings<
  S extends Pick<OrgSettings, "memberSpaces"> = Pick<OrgSettings, "memberSpaces">,
> {
  // Read only when one of the spaces is personal; a shared space does not need it.
  org: Pick<Org, "kind"> | null;
  // Read only when one of them is a member's own space, or already read; nothing else asks it.
  settings: S | null;
  // The names of the spaces' creators who still exist, when asked for.
  names: ReadonlyMap<string, string>;
  // The creators of the members' spaces among them who are still in the org.
  staying: ReadonlySet<string>;
}

// Whether the space, one of those `around` was read for, is archived.
export function archivedIn(space: Pick<Space, "kind" | "createdBy">, around: Surroundings) {
  return (
    !!around.settings &&
    archivedKnowing(
      space,
      around.org,
      around.settings,
      !!space.createdBy && around.staying.has(space.createdBy),
    )
  );
}

// A member's own space in trash, with its person, who put it there and how many threads it has.
export interface TrashedSpace extends Space {
  trashedAt: Date;
  ownerName: string | null;
  trashedByName: string | null;
  threadCount: number;
}

export interface NewSpace {
  orgId: string;
  kind: Space["kind"];
  name: string;
  primary?: boolean;
  everyoneRole?: EveryoneRole | null;
  createdBy: string;
}

// A space as its org's owners see it in the list of all its spaces.
export interface CatalogSpace extends Space {
  // Its name as everyone sees it, and who made it.
  displayName: string;
  ownerName: string | null;
  // How many people and groups have a role in it, and how many threads it has.
  memberCount: number;
  threadCount: number;
}

// Spaces in trash are left out of every list and role; only `find` and the trash's own reads
// return them.
export interface SpaceStore {
  // Makes the space with its creator as owner.
  create(space: NewSpace): Promise<Space>;
  find(id: string): Promise<Space | null>;
  // The org's spaces: primary ones first, then oldest first.
  listInOrg(orgId: string): Promise<Space[]>;
  // The user's highest role in each of the org's spaces where they have one: given to them, to a
  // group of theirs, or to everyone in the org while they are in it.
  rolesIn(orgId: string, userId: string): Promise<Map<string, SpaceRole>>;
  // The user's highest role in the space, as above, or null when they have none.
  roleOf(spaceId: string, userId: string): Promise<SpaceRole | null>;
  // Each of the users' highest role in the space, as above, for those who have one.
  rolesOf(spaceId: string, userIds: readonly string[]): Promise<Map<string, SpaceRole>>;
  // The roles given in the space to people and groups: people first, then groups, by name.
  grants(spaceId: string): Promise<Grant[]>;
  // A page of them, matching the text in the name or email, of the role if given.
  grantPage(spaceId: string, params: PageParams & { role?: SpaceRole }): Promise<Page<Grant>>;
  // A page of the org's spaces by the name everyone sees, matching the text in it, of the kind and
  // everyone's role if given ("none" for shared spaces open to no one in the org).
  catalogPage(
    orgId: string,
    params: PageParams & { kind?: Space["kind"]; everyone?: EveryoneRole | "none" },
  ): Promise<Page<CatalogSpace>>;
  // Gives the subject the role in the space, or changes the one it has.
  grant(spaceId: string, subject: Subject, role: SpaceRole): Promise<void>;
  revoke(spaceId: string, subject: Subject): Promise<void>;
  setEveryoneRole(id: string, role: EveryoneRole | null): Promise<Space>;
  // The user's own private space in a team org, or null when they have none.
  memberSpaceOf(orgId: string, userId: string): Promise<Space | null>;
  // The org's spaces whose default model is one of the refs.
  withDefaultModel(orgId: string, refs: string[]): Promise<Space[]>;
  rename(id: string, name: string): Promise<Space>;
  // Null goes back to the org's; a field left out is kept.
  setDefaults(id: string, changes: SpaceDefaultsChange): Promise<Space>;
  delete(id: string): Promise<void>;
  setArchivedAt(id: string, at: Date | null): Promise<void>;
  trash(id: string, by: string, at: Date): Promise<void>;
  untrash(id: string): Promise<void>;
  // The org's spaces in trash, the last put there first.
  trashedIn(orgId: string): Promise<TrashedSpace[]>;
  // The spaces put in trash at or before the time, in any org.
  trashedBefore(at: Date): Promise<Space[]>;
  // Every team org's members' own spaces, but those in trash.
  memberSpaces(): Promise<Space[]>;
}

// What spaces ask of the org's models.
export interface SpaceModels {
  // Refuses a model the org cannot use.
  requireModel(orgId: string, ref: string): Promise<void>;
  // Whether the model each space's new threads reply with takes images, from one read of the
  // org's models; `settings` is the org's, when already read.
  repliesTakeImages(
    orgId: string,
    settings?: OrgSettings,
  ): Promise<(space: Pick<Space, "defaultModel" | "defaultEffort">) => Promise<boolean>>;
}

export interface SpacesOptions {
  spaces: SpaceStore;
  threads: Pick<ThreadStore, "anyInSpace">;
  // Checks models chosen, and reads whether the model a space's new threads reply with takes
  // images; the entry point answers from the org's models, which rank above spaces.
  models: SpaceModels;
  directory: Pick<
    Directory,
    "org" | "roleIn" | "rolesIn" | "linkedRole" | "groupIdsOf" | "memberCount" | "users"
  >;
  settings: Pick<OrgSettingStore, "get">;
  hooks?: Hooks;
  now?: () => Date;
  // Whether files can be attached to posts at all.
  attaching?: boolean;
}

declare module "@/server/platform/kernel/hooks.ts" {
  interface HookEvents {
    // People may have lost a role in the org's spaces, or one of them went to trash.
    "space.accessChanged": { orgId: string };
  }
}

export type Spaces = ReturnType<typeof createSpaces>;

const DAY_MS = 24 * 60 * 60 * 1000;

// How long a member's own space stays archived before it is deleted.
export const ARCHIVE_DAYS = 90;

// Reading the space's threads; posting, steering, queueing and stopping in them; managing the
// space; deleting it, or deleting its threads and moving them out; choosing how much of it reaches
// them.
export type SpaceAction = "read" | "message" | "manage" | "remove" | "hear";

const ALLOWED: Record<SpaceRole, readonly SpaceAction[]> = {
  owner: ["read", "message", "manage", "remove", "hear"],
  messager: ["read", "message", "hear"],
  viewer: ["read", "hear"],
};

// What a person may still do in their own archived space.
const ARCHIVED_ALLOWED: readonly SpaceAction[] = ["read", "remove"];

const ARCHIVED = "This space is archived";

const RANK: Record<SpaceRole, number> = { viewer: 1, messager: 2, owner: 3 };

const REFUSED: Record<SpaceAction, string> = {
  read: "Space not found",
  message: "Only the space's messagers and owners can do this",
  manage: "Only the space's owner can do this",
  remove: "Only the space's owner can do this",
  hear: "Only the space's members can do this",
};

// What a caller already read of a space's org, so it is not read again.
interface Read {
  org?: Org | null;
  settings?: OrgSettings;
}

// Who acts: their org role is known for signed-in people, not for the authors of waiting messages.
type Who = Pick<Principal, "userId" | "orgId"> & { role?: OrgRole };

// Where a person stands in a space: their role there, if any, and whether it is archived.
export interface Standing {
  role: SpaceRole | null;
  archived: boolean;
}

// The space as the person stands in it, what they may do there.
export type SpaceAccess = Space & {
  role: SpaceRole | null;
  post: boolean;
  attach: boolean;
  manage: boolean;
  remove: boolean;
  hear: boolean;
  archived: boolean;
};

// The space as their lists show it: with whether its new threads' model takes images.
export type SpaceView = SpaceAccess & { replyImages: boolean };

// An owner of the space's team org, who manages its shared spaces.
function orgManages(who: Who, space: Space) {
  return (
    space.orgId === who.orgId && who.role === "owner" && space.kind === "shared" && !space.trashedAt
  );
}

// The one rule for what a person may do in a space: their org owns it and their role there allows
// the action, or they own the org and manage its shared spaces. An archived space only lets its
// person read it and clear it out.
export function allows(who: Who, space: Space, { role, archived }: Standing, action: SpaceAction) {
  if (archived) return role !== null && ARCHIVED_ALLOWED.includes(action);
  if (role !== null && ALLOWED[role].includes(action)) return true;
  return (action === "manage" || action === "remove") && orgManages(who, space);
}

// Where the person with the role stands in the space, one of those `around` was read for.
export function standingIn(space: Space, role: SpaceRole | null, around: Surroundings): Standing {
  return { role, archived: archivedIn(space, around) };
}

// What the person may do in the space; their own is their personal space, another's is named for
// its person, as `around` knows them.
export function accessIn(
  who: Who,
  space: Space,
  stands: Standing,
  around: Pick<Surroundings, "names">,
  attaching: boolean,
): SpaceAccess {
  const owner = space.createdBy ? around.names.get(space.createdBy) : null;
  const name = spaceNameFor(space, owner ?? "A former member", space.createdBy === who.userId);
  const post = allows(who, space, stands, "message");
  return {
    ...space,
    name,
    role: stands.role,
    post,
    attach: post && attaching,
    manage: allows(who, space, stands, "manage"),
    remove: allows(who, space, stands, "remove"),
    hear: allows(who, space, stands, "hear"),
    archived: stands.archived,
  };
}

export function createSpaces(options: SpacesOptions) {
  const { spaces, threads, models, directory, settings } = options;
  const now = options.now ?? (() => new Date());
  const accessChanged = (orgId: string) => options.hooks?.run("space.accessChanged", { orgId });

  // Someone new starts with their own space in their personal org.
  options.hooks?.on("person.signedUp", async ({ userId, orgId }) => {
    await spaces.create({
      orgId,
      kind: "personal",
      name: FIRST_SPACE_NAME,
      primary: true,
      createdBy: userId,
    });
  });

  // Members who came back get back the space they left. Whoever left or came back, and every
  // member when the org stops or starts allowing their spaces, starts or stops their countdown.
  options.hooks?.on("org.membersSettled", async ({ orgId, joined }) => {
    for (const userId of joined) {
      const own = await spaces.memberSpaceOf(orgId, userId);
      if (own) await spaces.grant(own.id, { kind: "user", id: userId }, "owner");
    }
    await noteArchived(orgId);
  });
  options.hooks?.on("org.personalSpacesChanged", async ({ orgId }) => noteArchived(orgId));

  // Notes since when each member's space of the org, or of every org, is archived, and forgets it
  // once it is not.
  async function noteArchived(orgId?: string, at = now()) {
    for (const space of await spaces.memberSpaces()) {
      if (orgId && space.orgId !== orgId) continue;
      const isArchived = await archived(space);
      if (isArchived && !space.archivedAt) await spaces.setArchivedAt(space.id, at);
      else if (!isArchived && space.archivedAt) await spaces.setArchivedAt(space.id, null);
    }
  }

  // A team org member's own private space.
  async function memberSpace(space: Space) {
    return space.kind === "personal" && memberSpaceIn(space, await directory.org(space.orgId));
  }

  // What working out the standing of the org's spaces needs, read once for all of them: the org
  // when one is personal, its settings and which of their persons are still in it when one is a
  // member's own, and, when asked, the names of who made them. What the caller already read is
  // given and not read again.
  async function surroundings(
    orgId: string,
    list: readonly Space[],
    read: Read & { names?: boolean } = {},
  ): Promise<Surroundings<OrgSettings>> {
    const org =
      read.org !== undefined
        ? read.org
        : list.some((space) => space.kind === "personal")
          ? await directory.org(orgId)
          : null;
    const members = list.filter((space) => memberSpaceIn(space, org));
    const orgSettings = read.settings ?? (members.length ? await settings.get(orgId) : null);
    const creators = (spaces: readonly Space[]) => [
      ...new Set(spaces.flatMap((space) => (space.createdBy ? [space.createdBy] : []))),
    ];
    const asked = orgSettings?.memberSpaces ? creators(members) : [];
    const named = read.names ? creators(list) : [];
    const [roles, users] = await Promise.all([
      asked.length ? directory.rolesIn(orgId, asked) : new Map<string, OrgRole>(),
      named.length ? directory.users(named) : new Map<string, { name: string }>(),
    ]);
    return {
      org,
      settings: orgSettings,
      names: new Map([...users].map(([id, user]) => [id, user.name])),
      staying: new Set(roles.keys()),
    };
  }

  // A member's space while their org does not allow them, or while its person is not in the org.
  // Worked out whenever it is asked, so allowing them again, or rejoining, restores it.
  async function archived(space: Space) {
    return archivedIn(space, await surroundings(space.orgId, [space]));
  }

  // The person's role in the space, or null when its org is not theirs, they have none or it is in
  // trash.
  async function roleIn(who: Who, space: Space) {
    return space.orgId === who.orgId && !space.trashedAt
      ? await spaces.roleOf(space.id, who.userId)
      : null;
  }

  // The space in trash, when the principal put it there or owns its org.
  async function requireTrashed(principal: Principal, id: string) {
    const space = await spaces.find(id);
    if (
      !space?.trashedAt ||
      space.orgId !== principal.orgId ||
      (principal.role !== "owner" && space.trashedBy !== principal.userId)
    ) {
      throw new ServiceError(404, REFUSED.read);
    }
    return space;
  }

  // Where the person stands in the space, read once for every action asked about: their role
  // there and whether it is archived.
  async function standing(who: Who, space: Space, given?: SpaceRole | null): Promise<Standing> {
    return {
      role: given === undefined ? await roleIn(who, space) : given,
      archived: await archived(space),
    };
  }

  async function can(who: Who, space: Space, action: SpaceAction) {
    return allows(who, space, await standing(who, space), action);
  }

  async function canSee(who: Who, space: Space) {
    return can(who, space, "read");
  }

  // The org's spaces the principal has a role in, as `roles` says, and, for a team org's owners,
  // its other shared ones.
  async function listed(principal: Principal, roles: ReadonlyMap<string, unknown>) {
    return (await spaces.listInOrg(principal.orgId)).filter(
      (space) => roles.has(space.id) || orgManages(principal, space),
    );
  }

  // The space with the person's role when they can read it, otherwise null.
  async function findVisible(who: Who, id: string): Promise<(Space & { role: SpaceRole }) | null> {
    const space = await spaces.find(id);
    const role = space && (await roleIn(who, space));
    return space && role ? { ...space, role } : null;
  }

  // The spaces of one org as the person sees them, each with their role there as `roles` says,
  // and with whether its new threads' model takes images: the org, its settings, the spaces'
  // creators and the org's models read once for them all. `read` is what the caller already read;
  // without `names`, a space named for its person is named for a former member.
  async function views(
    who: Who,
    list: readonly Space[],
    roles: (space: Space) => SpaceRole | null,
    read: Read & { names?: boolean } = {},
  ): Promise<SpaceView[]> {
    const [first] = list;
    if (!first) return [];
    const around = await surroundings(first.orgId, list, { names: true, ...read });
    const accesses = list.map((space) =>
      accessIn(who, space, standingIn(space, roles(space), around), around, !!options.attaching),
    );
    let takes: ReturnType<SpaceModels["repliesTakeImages"]> | undefined;
    return mapAsync(accesses, async (access) => ({
      ...access,
      replyImages:
        !access.attach ||
        (await (
          await (takes ??= models.repliesTakeImages(first.orgId, around.settings ?? undefined))
        )(access)),
    }));
  }

  // One space as the person sees it, with their role there when given.
  async function view(who: Who, space: Space, given?: SpaceRole | null): Promise<SpaceView> {
    const role = given === undefined ? await roleIn(who, space) : given;
    const [one] = await views(who, [space], () => role);
    return one!;
  }

  // The space when the principal may take the action there. A space they cannot see is not found,
  // so its existence does not leak; one they can see but not act on is forbidden.
  async function require(
    principal: Who,
    id: string,
    action: SpaceAction = "read",
  ): Promise<SpaceAccess> {
    const space = await spaces.find(id);
    const role = space && (await roleIn(principal, space));
    if (!space || (!role && !orgManages(principal, space))) {
      throw new ServiceError(404, REFUSED.read);
    }
    const around = await surroundings(space.orgId, [space], { names: true });
    const stands = standingIn(space, role, around);
    refuseUnless(principal, space, stands, action);
    return accessIn(principal, space, stands, around, !!options.attaching);
  }

  // Refuses the action, as `require` does, unless the person's standing allows it.
  function refuseUnless(who: Who, space: Space, stands: Standing, action: SpaceAction) {
    if (allows(who, space, stands, action)) return;
    throw new ServiceError(
      403,
      stands.archived
        ? ARCHIVED
        : stands.role
          ? REFUSED[action]
          : "Add yourself in Members to read its threads",
    );
  }

  // The shared space, for changing who is in it.
  async function requireShared(principal: Principal, id: string) {
    const space = await require(principal, id, "manage");
    if (space.kind !== "shared") {
      throw new ServiceError(409, "A private space has no other members");
    }
    return space;
  }

  // Whether the principal may make spaces in their org.
  async function canCreate(principal: Principal) {
    if (principal.role === "owner") return true;
    return (await settings.get(principal.orgId)).spaceCreation === "members";
  }

  return {
    can,
    standing,
    allows,
    refuseUnless,
    canSee,
    canCreate,
    findVisible,
    require,

    // Whether the space is archived; false for one that is gone.
    async isArchived(id: string) {
      const space = await spaces.find(id);
      return !!space && (await archived(space));
    },

    // The id of the org that owns the space, or null for one that is gone.
    async orgOf(id: string) {
      return (await spaces.find(id))?.orgId ?? null;
    },

    // Whether the space is in trash or gone.
    async isGone(id: string) {
      const space = await spaces.find(id);
      return !space || !!space.trashedAt;
    },

    // Whether the agent may run in the space's threads.
    async runsIn(space: Space) {
      return !space.trashedAt && !(await archived(space));
    },

    // The spaces the principal has a role in and, for a team org's owners, its other shared ones.
    async list(principal: Principal): Promise<SpaceView[]> {
      const roles = await spaces.rolesIn(principal.orgId, principal.userId);
      return views(
        principal,
        await listed(principal, roles),
        (space) => roles.get(space.id) ?? null,
        {
          settings: await settings.get(principal.orgId),
        },
      );
    },

    // Those of them the principal reads now, archived ones left out.
    async readable(principal: Principal): Promise<Space[]> {
      const roles = await spaces.rolesIn(principal.orgId, principal.userId);
      const list = await listed(principal, roles);
      const around = await surroundings(principal.orgId, list);
      return list.filter((space) => {
        const stands = standingIn(space, roles.get(space.id) ?? null, around);
        return !stands.archived && allows(principal, space, stands, "read");
      });
    },

    // A page of every space of a team org for its owners, shared ones and its members' private
    // ones, with who made each, how many people and groups have a role there, and how many threads
    // it has.
    async catalog(
      principal: Principal,
      params: PageParams & { kind?: Space["kind"]; everyone?: EveryoneRole | "none" },
    ) {
      const org = await directory.org(principal.orgId);
      if (org?.kind !== "team" || principal.role !== "owner") {
        throw new ServiceError(403, "Only the organization's owners can see all its spaces");
      }
      const roles = await spaces.rolesIn(principal.orgId, principal.userId);
      const page = await spaces.catalogPage(principal.orgId, params);
      // Each comes with the name everyone sees and who made it, so neither is read again.
      const shown = await views(principal, page.items, (space) => roles.get(space.id) ?? null, {
        org,
        settings: await settings.get(principal.orgId),
        names: false,
      });
      return {
        ...page,
        items: shown.map((space, i) => {
          const { displayName, ownerName, memberCount, threadCount } = page.items[i]!;
          return { ...space, name: displayName, ownerName, memberCount, threadCount };
        }),
      };
    },

    // In a team org a new space is shared; in a personal one, private.
    async create(principal: Principal, name: string): Promise<SpaceView> {
      const team = (await directory.org(principal.orgId))?.kind === "team";
      if (team && !(await canCreate(principal))) {
        throw new ServiceError(403, "Only the organization's owners can make spaces");
      }
      const space = await spaces.create({
        orgId: principal.orgId,
        kind: team ? "shared" : "personal",
        name,
        createdBy: principal.userId,
      });
      return view(principal, space, "owner");
    },

    // Makes the principal's own private space in their team org, when it allows them one and they
    // have none.
    async createMine(principal: Principal): Promise<SpaceView> {
      if ((await directory.org(principal.orgId))?.kind !== "team") {
        throw new ServiceError(409, "A personal organization has its own space");
      }
      if (!(await settings.get(principal.orgId)).memberSpaces) {
        throw new ServiceError(403, "This organization does not allow personal spaces");
      }
      if (await spaces.memberSpaceOf(principal.orgId, principal.userId)) {
        throw new ServiceError(409, "You already have a space");
      }
      const space = await spaces.create({
        orgId: principal.orgId,
        kind: "personal",
        name: FIRST_SPACE_NAME,
        primary: true,
        createdBy: principal.userId,
      });
      return view(principal, space, "owner");
    },

    // A person's own space keeps their name.
    async rename(principal: Principal, id: string, name: string) {
      const space = await require(principal, id, "manage");
      if (namedForPerson(space)) {
        throw new ServiceError(409, "A personal space is named for its person");
      }
      return view(principal, await spaces.rename(id, name));
    },

    // A default model must be one the org can use now; null goes back to the org's, as it does for
    // the agent's name.
    async setDefaults(principal: Principal, id: string, changes: SpaceDefaultsChange) {
      await require(principal, id, "manage");
      if (changes.model) await models.requireModel(principal.orgId, changes.model);
      // Seen again after the model check, which waits on providers.
      await require(principal, id, "manage");
      return view(principal, await spaces.setDefaults(id, changes));
    },

    // A member's space goes to trash with its threads, by its person or by one of the org's
    // owners, who never read it, and the agent stops there; any other space is deleted once it has
    // no threads.
    async remove(principal: Principal, id: string) {
      const found = await spaces.find(id);
      const member =
        !!found &&
        !found.trashedAt &&
        (await memberSpace(found)) &&
        found.orgId === principal.orgId;
      const space =
        member && principal.role === "owner" ? found : await require(principal, id, "remove");
      if (member) {
        await spaces.trash(space.id, principal.userId, now());
        await accessChanged(space.orgId);
        return;
      }
      if (space.primary) throw new ServiceError(409, `${space.name} cannot be deleted`);
      if (await threads.anyInSpace(id)) {
        throw new ServiceError(409, "Only a space without threads can be deleted");
      }
      await spaces.delete(id);
    },

    // The org's spaces in trash: all of them for its owners, those they put there for anyone else.
    async trash(principal: Principal) {
      return (await spaces.trashedIn(principal.orgId))
        .filter((space) => principal.role === "owner" || space.trashedBy === principal.userId)
        .map((space) => ({
          ...space,
          name: spaceNameFor(
            space,
            space.ownerName ?? "A former member",
            space.createdBy === principal.userId,
          ),
        }));
    },

    // Takes the space out of trash as it was, unless its person has made another since.
    async restore(principal: Principal, id: string) {
      const space = await requireTrashed(principal, id);
      if (space.createdBy && (await spaces.memberSpaceOf(space.orgId, space.createdBy))) {
        throw new ServiceError(409, "Its person has made another space since");
      }
      await spaces.untrash(id);
      // Its person may have left and come back while it was in trash.
      if (space.createdBy && (await directory.roleIn(space.orgId, space.createdBy))) {
        await spaces.grant(id, { kind: "user", id: space.createdBy }, "owner");
      }
      await noteArchived(space.orgId);
    },

    // Deletes the space in trash with its threads for good.
    async purge(principal: Principal, id: string) {
      await spaces.delete((await requireTrashed(principal, id)).id);
    },

    // Deletes for good the spaces in trash for longer than its days, and the members' spaces
    // archived for longer than theirs, first noting since when those not yet noted are archived.
    // Answers how many went.
    async sweep(at = now()) {
      await noteArchived(undefined, at);
      const before = (days: number) => at.getTime() - days * DAY_MS;
      const gone = [
        ...(await spaces.trashedBefore(new Date(before(TRASH_DAYS)))),
        ...(await filterAsync(
          await spaces.memberSpaces(),
          async (space) =>
            !!space.archivedAt &&
            space.archivedAt.getTime() <= before(ARCHIVE_DAYS) &&
            (await archived(space)),
        )),
      ];
      for (const space of gone) await spaces.delete(space.id);
      return gone.length;
    },

    // Who is in the space and how, a page at a time: the roles given to people and groups, and to
    // everyone in the org; each person's role as it works out, and what gives it when that is not
    // their own. The asker may not change their own role, nor the last owner's.
    async members(
      principal: Principal,
      id: string,
      params: PageParams & { role?: SpaceRole },
    ): Promise<SpaceMembers> {
      const found = await spaces.find(id);
      const space = await require(principal, id, found && (await can(principal, found, "manage"))
        ? "manage"
        : "read");
      const orgName = (await directory.org(space.orgId))?.name ?? "";
      const all = await spaces.grants(id);
      const groupGrants = all.filter((grant) => grant.subject.kind === "group");
      const owners = all.filter(
        (grant) => grant.subject.kind === "user" && grant.role === "owner",
      ).length;
      const page = await spaces.grantPage(id, params);
      return {
        kind: space.kind,
        everyoneRole: space.everyoneRole,
        orgName,
        grants: {
          ...page,
          items: await mapAsync(page.items, async (grant) => {
            const { subject, role, name, email } = grant;
            let effective = role;
            let via: { name: string; groupId: string | null } | null = null;
            const groups =
              subject.kind === "user" ? await directory.groupIdsOf(space.orgId, subject.id) : [];
            const covering = groupGrants.filter((other) => groups.includes(other.subject.id));
            for (const other of covering) {
              if (RANK[other.role] > RANK[effective]) {
                effective = other.role;
                via = { name: other.name, groupId: other.subject.id };
              }
            }
            if (
              subject.kind === "user" &&
              space.everyoneRole &&
              RANK[space.everyoneRole] > RANK[effective]
            ) {
              effective = space.everyoneRole;
              via = { name: `Everyone in ${orgName}`, groupId: null };
            }
            return {
              kind: subject.kind,
              id: subject.id,
              name,
              email,
              role,
              effective,
              via: via?.name ?? null,
              viaGroupId: via?.groupId ?? null,
              coveredBy: covering.map((other) => ({ name: other.name, role: other.role })),
              memberCount:
                subject.kind === "group" ? await directory.memberCount(subject.id) : null,
              locked:
                subject.kind !== "user"
                  ? null
                  : subject.id === principal.userId
                    ? ("self" as const)
                    : role === "owner" && owners <= 1
                      ? ("last_owner" as const)
                      : null,
            };
          }),
        },
      };
    },

    // Gives a person or group of the org a role in the shared space, changes it, or with null
    // takes it away.
    async setMember(principal: Principal, id: string, subject: Subject, role: SpaceRole | null) {
      const space = await requireShared(principal, id);
      if (subject.kind === "user" && !(await directory.roleIn(space.orgId, subject.id))) {
        throw new ServiceError(404, "Member not found");
      }
      if (subject.kind === "group" && !(await directory.linkedRole(space.orgId, subject.id))) {
        throw new ServiceError(404, "Group not found");
      }
      if (role) await spaces.grant(id, subject, role);
      else await spaces.revoke(id, subject);
      await accessChanged(space.orgId);
    },

    // The role everyone in the org has in the shared space, now and later; null for none.
    async setEveryone(principal: Principal, id: string, role: EveryoneRole | null) {
      const space = await requireShared(principal, id);
      const changed = await spaces.setEveryoneRole(id, role);
      await accessChanged(space.orgId);
      return view(principal, changed);
    },
  };
}
