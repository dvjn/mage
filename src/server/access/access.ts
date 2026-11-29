// The one rule for what a person may do in a thread. Members of its space act as their role there
// allows; anyone else may act only as a guest of that one thread, given access while theirs lasts or
// through the thread being shared with its org, reading it and, when their role is to message,
// posting in it, changing their own waiting messages, and stopping or retrying the agent.
// Everything else about the thread and its space stays with the space's members. In an archived
// space a guest only reads, and in one in trash not even that. A subagent's thread is reached as
// the thread that started its subagents is.
// What the rule needs is read once into a reader: the thread, its space with the person's role
// there and whether it is archived, its org and the org's settings, and for someone who is not a
// member, their guest, group and org-wide access. The reader answers every question after that
// without reading again.

import type { GuestStanding, GuestStore } from "@/server/guests/service.ts";
import { ServiceError } from "@/server/platform/kernel/errors.ts";
import type { Directory, Org } from "@/server/orgs/directory.ts";
import type { Principal } from "@/server/platform/identity.ts";
import type { OrgSettings, OrgSettingStore } from "@/server/orgs/service.ts";
import {
  archivedFrom,
  type Space,
  type SpaceAction,
  type SpaceRole,
  type SpaceStore,
  type Spaces,
} from "@/server/spaces/service.ts";
import type { Thread, ThreadStore } from "@/server/journal/thread/index.ts";
import type { ThreadRole } from "@/shared/guests.ts";

export interface AccessOptions {
  spaceStore: Pick<SpaceStore, "find" | "roleOf" | "rolesOf">;
  spaces: Pick<Spaces, "allows" | "refuseUnless">;
  threads: Pick<ThreadStore, "find">;
  guests: Pick<GuestStore, "standingIn" | "standingOfUsers">;
  directory: Pick<Directory, "roleIn" | "rolesIn" | "org">;
  settings: Pick<OrgSettingStore, "get">;
  now?: () => Date;
}

export type ThreadAccess = ReturnType<typeof createAccess>;

// Reading the thread; posting, changing one's waiting messages, stopping and retrying the agent;
// renaming it and changing its model; inviting and revoking guests; leaving other people's
// messages out of its current branch; deleting it or moving it to another space.
export type ThreadAction = "read" | "post" | "arrange" | "share" | "rewrite" | "delete" | "move";

// What each action needs of a member's role in the space.
const SPACE_ACTION: Record<ThreadAction, SpaceAction> = {
  read: "read",
  post: "message",
  arrange: "message",
  share: "message",
  rewrite: "manage",
  delete: "remove",
  move: "remove",
};

const GUEST_ALLOWED: readonly ThreadAction[] = ["read", "post"];

// A guest sees the space's name and nothing else of it. `viaOrg` is set when the thread's general
// access for the org is all they have.
export type Access =
  | { via: "space"; role: SpaceRole }
  | { via: "guest"; spaceName: string; role: ThreadRole; viaOrg: boolean };

type Who = Pick<Principal, "userId" | "orgId"> & Partial<Pick<Principal, "role">>;

// Only access builds a scope: the brand keeps any other code from making one up, so a function
// taking a scope can trust it was read and checked here.
declare const scoped: unique symbol;

// A person before one thread, with everything the rule asks about read once. The space, the org
// and its settings are the thread's own, whoever reads it.
export interface ThreadScope {
  readonly [scoped]: true;
  principal: Who;
  thread: Thread;
  // Null once the space is gone.
  space: (Space & { role: SpaceRole | null; archived: boolean }) | null;
  org: Org | null;
  settings: OrgSettings | null;
  // How they come to the thread; null when they may not.
  via: Access | null;
  // Set when they were its guest and that access has ended.
  ended: boolean;
  // Whether they may take the action in the thread.
  can(action: ThreadAction): boolean;
  // Whether their standing in the thread's space allows the action there.
  canInSpace(action: SpaceAction): boolean;
}

// The name callers knew a scope by.
export type Reader = ThreadScope;

// What the agent's run in a thread stands on, read once: the thread, its space, the space's org
// and the org's settings, and whether the space is archived. The run acts for the thread, not for
// a person, so there is no principal and nothing about anyone's role. Built only here, like a
// thread scope.
export interface AgentScope {
  readonly [scoped]: true;
  thread: Thread;
  space: Space;
  // Read only for a personal space, whose standing turns on it; null for a shared one.
  org: Org | null;
  settings: OrgSettings;
  archived: boolean;
}

// Whether two threads are read alike: those of one tree in one space, a subagent's as its starter's.
export function readAlike(one: Thread, other: Thread) {
  return (
    (one.rootThreadId ?? one.id) === (other.rootThreadId ?? other.id) &&
    one.spaceId === other.spaceId
  );
}

// A non-member's role as a guest of the thread, from what was read of them: their own access while
// it lasts, unless the space is gone; then any group's; then the org's, when they are in it.
// `given` is what they hold apart from the org's; `ended` is set when their own access has ended.
function asGuest(
  facts: Omit<GuestStanding, "hostSpaceName"> | undefined,
  gone: boolean,
  member: boolean,
  at: Date,
) {
  let ended = false;
  const guest = facts?.own;
  const own =
    guest && !gone
      ? !!guest.revokedAt || (!!guest.accessUntil && guest.accessUntil <= at)
        ? ((ended = true), null)
        : guest.role
      : null;
  const grouped = gone ? null : (facts?.group ?? null);
  const given: ThreadRole | null =
    own === "message" || grouped === "message" ? "message" : (own ?? grouped);
  const shared = member ? (facts?.orgAccess ?? "none") : "none";
  const fromOrg = shared === "none" ? null : shared;
  const role: ThreadRole | null =
    given === "message" || fromOrg === "message" ? "message" : (given ?? fromOrg);
  return { given, role, ended };
}

// Whether a guest with the role may take the action.
function guestMay(role: ThreadRole, archived: boolean, action: ThreadAction) {
  if (action === "read") return true;
  // Every action a guest may take past reading needs what posting does.
  return GUEST_ALLOWED.includes(action) && role === "message" && !archived;
}

export function createAccess(options: AccessOptions) {
  const { spaceStore, spaces, threads, guests, directory, settings } = options;
  const now = options.now ?? (() => new Date());

  // Reads what the rule needs to know of the person and each of the threads, at once: each space,
  // org and setting once however many threads share it, and what makes them a guest in one read
  // for all the threads they are not a member for.
  async function scopes(who: Who, list: readonly Thread[]): Promise<Map<string, ThreadScope>> {
    const once = <V>(read: (key: string) => Promise<V>) => {
      const known = new Map<string, Promise<V>>();
      return (key: string) => {
        let value = known.get(key);
        if (!value) known.set(key, (value = read(key)));
        return value;
      };
    };
    const spaceOf = once((id) => spaceStore.find(id));
    const roleIn = once((spaceId) => spaceStore.roleOf(spaceId, who.userId));
    const orgOf = once((orgId) => directory.org(orgId));
    const settingsOf = once((orgId) => settings.get(orgId));
    const inOrg = once((orgId) => directory.roleIn(orgId, who.userId));
    const creatorIn = once(async (spaceId) => {
      const found = await spaceOf(spaceId);
      return found?.createdBy ? !!(await directory.roleIn(found.orgId, found.createdBy)) : false;
    });

    const spaced = [];
    for (const thread of list) {
      const found = await spaceOf(thread.spaceId);
      const gone = !found || !!found.trashedAt;
      const role =
        found && found.orgId === who.orgId && !found.trashedAt ? await roleIn(found.id) : null;
      const org = found && (await orgOf(found.orgId));
      const orgSettings = found && (await settingsOf(found.orgId));
      const archived =
        !!found &&
        !!orgSettings &&
        (await archivedFrom(found, org, orgSettings, () => creatorIn(found.id)));
      spaced.push({ thread, found, gone, role, org, orgSettings, archived });
    }
    const roots = [
      ...new Set(
        spaced.filter((one) => !one.role).map(({ thread }) => thread.rootThreadId ?? thread.id),
      ),
    ];
    const standing = await guests.standingIn(roots, who.userId, now());

    const read = new Map<string, ThreadScope>();
    for (const { thread, found, gone, role, org, orgSettings, archived } of spaced) {
      const space = found && { ...found, role, archived };
      let via: Access | null = null;
      let ended = false;
      if (role) {
        via = { via: "space", role };
      } else {
        const facts = standing.get(thread.rootThreadId ?? thread.id);
        const member = !gone && !!found && !!(await inOrg(found.orgId));
        const { given, role: guestRole, ended: hadEnded } = asGuest(facts, gone, member, now());
        ended = hadEnded;
        if (guestRole) {
          via = {
            via: "guest",
            spaceName: facts?.hostSpaceName ?? "",
            role: guestRole,
            viaOrg: given === null,
          };
        }
      }

      const held = { role, archived };
      const canInSpace = (action: SpaceAction) =>
        !!space && spaces.allows(who, space, held, action);
      const shown = via;
      read.set(thread.id, {
        principal: who,
        thread,
        space,
        org,
        settings: orgSettings,
        via,
        ended: !via && ended,
        canInSpace,
        can(action) {
          if (!shown) return false;
          if (shown.via === "space") return canInSpace(SPACE_ACTION[action]);
          return guestMay(shown.role, archived, action);
        },
      } as ThreadScope);
    }
    return read;
  }

  // Reads what the rule needs to know of the person and the thread.
  async function reader(who: Who, thread: Thread): Promise<ThreadScope> {
    return (await scopes(who, [thread])).get(thread.id)!;
  }

  // The reader before the thread with the id, when they may take the action in it, with the
  // thread as it was read for that. A thread they
  // cannot reach is not found, so its existence does not leak; a guest whose access has ended is
  // told so; one they can reach but not act on is forbidden.
  async function require(principal: Principal, id: string, action: ThreadAction = "read") {
    const thread = await threads.find(id);
    if (!thread) throw new ServiceError(404, "Thread not found");
    const read = await reader(principal, thread);
    const { via } = read;
    if (!via) {
      if (read.ended) {
        throw new ServiceError(410, "Your access to this thread has ended", "access_ended");
      }
      throw new ServiceError(404, "Thread not found");
    }
    if (via.via === "space") {
      spaces.refuseUnless(principal, read.space!, read.space!, SPACE_ACTION[action]);
    } else if (!GUEST_ALLOWED.includes(action)) {
      throw new ServiceError(403, "Guests of a thread cannot do this");
    } else if (via.role !== "message" && action !== "read") {
      throw new ServiceError(403, "You can only read this thread");
    } else if (!read.can(action)) {
      throw new ServiceError(403, "This space is archived");
    }
    return { ...read, thread } as ThreadScope & { via: Access; principal: Principal };
  }

  // Those of the users who may take the action in the scope's thread, each as `can` would answer
  // for them in the thread's org. The thread, its space, org and settings are the scope's; what
  // stands for the users is read for all of them at once: their roles in the space, then for the
  // rest their guest access, then, when the thread is shared with its org, their roles in it.
  async function allowedAmong(
    scope: ThreadScope,
    userIds: readonly string[],
    action: ThreadAction,
  ): Promise<Set<string>> {
    const { space, thread } = scope;
    const allowed = new Set<string>();
    const ids = [...new Set(userIds)];
    if (!space || ids.length === 0) return allowed;
    const gone = !!space.trashedAt;
    const { archived } = space;
    const roles = gone ? new Map<string, SpaceRole>() : await spaceStore.rolesOf(space.id, ids);
    for (const [userId, role] of roles) {
      const who = { userId, orgId: space.orgId };
      if (spaces.allows(who, space, { role, archived }, SPACE_ACTION[action])) allowed.add(userId);
    }
    // Nobody but a member reaches a thread in a space in trash.
    const others = ids.filter((id) => !roles.has(id));
    if (gone || others.length === 0) return allowed;
    const standing = await guests.standingOfUsers(thread.rootThreadId ?? thread.id, others, now());
    const shared = [...standing].filter(([, facts]) => facts.orgAccess !== "none");
    const inOrg =
      shared.length > 0
        ? await directory.rolesIn(
            space.orgId,
            shared.map(([userId]) => userId),
          )
        : new Map<string, unknown>();
    const at = now();
    for (const userId of others) {
      const { role } = asGuest(standing.get(userId), gone, inOrg.has(userId), at);
      if (role && guestMay(role, archived, action)) allowed.add(userId);
    }
    return allowed;
  }

  // What the agent's run in the thread stands on; null once its space is gone.
  async function agentScope(thread: Thread): Promise<AgentScope | null> {
    const space = await spaceStore.find(thread.spaceId);
    if (!space) return null;
    // Only a personal space's standing turns on its org, as the spaces' own rule reads it.
    const org = space.kind === "personal" ? await directory.org(space.orgId) : null;
    const orgSettings = await settings.get(space.orgId);
    const archived = await archivedFrom(space, org, orgSettings, async () =>
      space.createdBy ? !!(await directory.roleIn(space.orgId, space.createdBy)) : false,
    );
    return { thread, space, org, settings: orgSettings, archived } as AgentScope;
  }

  return {
    reader,
    scopes,
    require,
    allowedAmong,
    agentScope,

    // The reader before the thread, when they may come to it at all.
    async of(who: Who, thread: Thread): Promise<ThreadScope | null> {
      const read = await reader(who, thread);
      return read.via ? read : null;
    },

    async can(who: Who, thread: Thread, action: ThreadAction) {
      return (await reader(who, thread)).can(action);
    },

    // Whether they may read the thread; from what was read of them before another, when given and
    // that one is read alike.
    async canRead(who: Who, thread: Thread, known?: Pick<ThreadScope, "thread" | "can">) {
      if (known && readAlike(known.thread, thread)) return known.can("read");
      return (await reader(who, thread)).can("read");
    },
  };
}
