// What the agent can use in a thread, as one reader before it sees it: its space's tools, its org's
// models, and the reader as tools' rules judge them. Loaded once for an authorized scope, so the
// views of one request decide from what was read once rather than reading it again.

import type { ThreadAccess, ThreadScope } from "@/server/access/access.ts";
import type { Models } from "@/server/models/service.ts";
import type { Directory } from "@/server/orgs/directory.ts";

import { canPostIn, type Person, personOf } from "./authority.ts";
import type { OrgRead, SpaceTools, Tools } from "./registry.ts";

// What the agent can use in the scope's thread, as read once for the scope's reader.
export interface Capabilities {
  tools: SpaceTools;
  // The org's connections and the models their lists have, as `replyFrom` reads them.
  models: Awaited<ReturnType<Models["modelsOf"]>>;
  // The reader as tools' rules judge them in the thread's space.
  person: Person;
}

// An authorized scope, with what the agent can use in its thread; null once its space is gone.
export type Scope = ThreadScope & { capabilities: Capabilities | null };

export interface CapabilitiesOptions {
  tools: Pick<Tools, "toolsIn">;
  models: Pick<Models, "modelsOf">;
  directory: Pick<Directory, "groupIdsOf">;
  // How a reader from another org comes to the thread in its space's org.
  access: Pick<ThreadAccess, "of">;
}

export type CapabilitiesLoader = ReturnType<typeof createCapabilities>;

export function createCapabilities(options: CapabilitiesOptions) {
  const { tools, models, directory, access } = options;

  // The reader as tools' rules judge them: whether they can post, by how they come to the thread in
  // its space's org, and the groups they are in there, read only when they can post, since nothing
  // names a person who cannot.
  async function personOfScope(scope: ThreadScope): Promise<Person> {
    const space = scope.space!;
    const { principal, thread } = scope;
    // How they come to the thread was read in its space's org when that is theirs.
    const via =
      principal.orgId === space.orgId
        ? scope.via
        : ((await access.of({ userId: principal.userId, orgId: space.orgId }, thread))?.via ??
          null);
    const canPost = canPostIn(via);
    const groups = canPost ? await directory.groupIdsOf(space.orgId, principal.userId) : [];
    return personOf(principal.userId, canPost, groups);
  }

  // What the agent can use in the scope's thread: the space's tools, with the org's settings the
  // scope read; the org's models; and the reader; each read once, those apart at once. Null once
  // the space is gone.
  async function of(scope: ThreadScope): Promise<Capabilities | null> {
    const { space, settings } = scope;
    if (!space) return null;
    const org: OrgRead | undefined = settings ? () => Promise.resolve(settings) : undefined;
    const [now, lists, person] = await Promise.all([
      tools.toolsIn(space, org),
      models.modelsOf(space.orgId),
      personOfScope(scope),
    ]);
    return { tools: now, models: lists, person };
  }

  return {
    of,
    // The scope with what the agent can use in its thread.
    async scope<S extends ThreadScope>(
      scope: S,
    ): Promise<S & { capabilities: Capabilities | null }> {
      return { ...scope, capabilities: await of(scope) };
    },
  };
}
