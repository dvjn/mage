// Hosts: machines an org's owners add for all its spaces, or a space's managers for that space
// alone, for agents to work on. Mage makes each host's keypair and keeps the private key sealed;
// the person adding it authorizes the public key for the host's login user, who must have
// passwordless sudo. A check logs in, pins the host key the first time, and marks the host ready
// or failed with why; a host key that changes later fails every check and every use. A host is
// named by its name, unique in the org across the org's and its spaces' hosts. Hosts are not
// changed: one is removed and added again.

import { ulid } from "ulid";

import { ServiceError } from "@/server/kernel/errors.ts";
import type { Principal } from "@/server/orgs/identity.ts";
import type { Spaces } from "@/server/spaces/service.ts";
import { serialByKey } from "@/server/kernel/async.ts";
import type { Toolset } from "@/server/tools/registry.ts";
import {
  type EnvironmentHost,
  type EnvironmentHostList,
  newEnvironmentHostSchema,
  type NewEnvironmentHost,
} from "@/shared/environments.ts";

import type { EnvironmentAdapter } from "./adapter.ts";
import { createCloser } from "./closing.ts";
import type { EnvironmentStore, HostRow } from "./store.ts";
import { workspaceToolset } from "./workspaces.ts";

const NOT_FOUND = "Host not found";
const ORG_ONLY = "Only the organization's owners can do this";

export interface EnvironmentsOptions {
  store: EnvironmentStore;
  spaces: Pick<Spaces, "require">;
  adapter: EnvironmentAdapter;
  generateKeypair: () => { privateKey: string; publicKey: string };
  now?: () => Date;
}

export type Environments = ReturnType<typeof createEnvironments>;

function summary(row: HostRow): EnvironmentHost {
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    description: row.description,
    address: row.address,
    port: row.port,
    login: row.login,
    publicKey: row.publicKey,
    status: row.status,
    error: row.error,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createEnvironments(options: EnvironmentsOptions) {
  const { store, spaces, adapter } = options;
  const now = options.now ?? (() => new Date());
  // What is done on a workspace, one call at a time.
  const serial = serialByKey();
  const closer = createCloser({ store, adapter, now });

  // The host when the principal may manage it: an org's by its owners, a space's by those who
  // manage the space. One of another org is not found.
  async function manageable(principal: Principal, id: string) {
    const host = await store.find(id);
    if (!host || host.orgId !== principal.orgId) throw new ServiceError(404, NOT_FOUND);
    if (host.spaceId) await spaces.require(principal, host.spaceId, "manage");
    else if (principal.role !== "owner") throw new ServiceError(403, ORG_ONLY);
    return host;
  }

  async function add(principal: Principal, spaceId: string | null, input: NewEnvironmentHost) {
    if (spaceId) await spaces.require(principal, spaceId, "manage");
    else if (principal.role !== "owner") throw new ServiceError(403, ORG_ONLY);
    const fields = newEnvironmentHostSchema.parse(input);
    const keypair = options.generateKeypair();
    const row = await store.create({
      id: ulid(),
      orgId: principal.orgId,
      spaceId,
      ...fields,
      ...keypair,
      createdBy: principal.userId,
    });
    if (!row) throw new ServiceError(409, `A host named ${fields.name} is already here`);
    return summary(row);
  }

  return {
    // The org's own hosts, which its members may read.
    async orgHosts(principal: Principal): Promise<EnvironmentHostList> {
      return {
        org: [],
        own: (await store.listed(principal.orgId, null)).map(summary),
        canManage: principal.role === "owner",
      };
    },

    // A space's hosts for anyone who may read the space: the org's, then its own.
    async spaceHosts(principal: Principal, spaceId: string): Promise<EnvironmentHostList> {
      const space = await spaces.require(principal, spaceId);
      const [org, own] = await Promise.all([
        store.listed(space.orgId, null),
        store.listed(space.orgId, space.id),
      ]);
      return { org: org.map(summary), own: own.map(summary), canManage: space.manage };
    },

    addToOrg(principal: Principal, input: NewEnvironmentHost) {
      return add(principal, null, input);
    },

    addToSpace(principal: Principal, spaceId: string, input: NewEnvironmentHost) {
      return add(principal, spaceId, input);
    },

    // Logs in to the host and checks its sudo, pinning its host key the first time.
    async check(principal: Principal, id: string) {
      const host = await manageable(principal, id);
      const target = (await store.targetOf(host.id))!;
      const result = await adapter.check(target);
      await store.checked(
        host.id,
        result.ok
          ? { status: "ready", error: null, hostKey: result.hostKey }
          : { status: "failed", error: result.error, hostKey: result.hostKey },
        now(),
      );
      return summary((await store.find(host.id))!);
    },

    // Its workspaces go with it; their users stay on the machine.
    async remove(principal: Principal, id: string) {
      await manageable(principal, id);
      await store.remove(id);
    },

    // Closes the workspaces of deleted threads and those a host did not answer for; answers how
    // many it closed.
    sweep() {
      return closer.sweep();
    },

    toolset(): Toolset {
      return workspaceToolset({ store, adapter, serial, closer, now });
    },
  };
}
