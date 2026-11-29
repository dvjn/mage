// The shapes of a person before a thread and of the agent's run in one, as plain types, so that
// code below the one rule that builds them can take them. Only access builds a scope; the brand
// keeps any other code from making one up, so a function taking a scope can trust it was read and
// checked there.

import type { Org, OrgSettings } from "@/server/tenancy/orgs/index.ts";
import type { Space, SpaceAction, SpaceRole } from "@/server/tenancy/spaces/index.ts";
import type { Principal } from "@/server/platform/identity.ts";
import type { Thread } from "@/server/journal/thread/index.ts";
import type { ThreadRole } from "@/shared/guests.ts";

// Reading the thread; posting, changing one's waiting messages, stopping and retrying the agent;
// renaming it and changing its model; inviting and revoking guests; leaving other people's
// messages out of its current branch; deleting it or moving it to another space.
export type ThreadAction = "read" | "post" | "arrange" | "share" | "rewrite" | "delete" | "move";

// A guest sees the space's name and nothing else of it. `viaOrg` is set when the thread's general
// access for the org is all they have.
export type Access =
  | { via: "space"; role: SpaceRole }
  | { via: "guest"; spaceName: string; role: ThreadRole; viaOrg: boolean };

export type Who = Pick<Principal, "userId" | "orgId"> & Partial<Pick<Principal, "role">>;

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
// a person, so there is no principal and nothing about anyone's role. Built only by access, like a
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

// The gate to a thread, as code below access asks it; the app plugs access in.
export interface ThreadGate {
  // The reader before the thread, when they may come to it at all.
  of(who: Who, thread: Thread): Promise<ThreadScope | null>;
  // The reader before the thread with the id, when they may take the action in it.
  require(
    principal: Principal,
    id: string,
    action?: ThreadAction,
  ): Promise<ThreadScope & { via: Access; principal: Principal }>;
}
