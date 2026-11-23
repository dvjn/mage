// Hosts: machines an org's owners add for all its spaces, or a space's managers for that space
// alone, for agents to work on. Mage makes each host's keypair and keeps the private key sealed;
// the public key is authorized for the host's login user by hand, or by Mage logging in once with
// that user's password, which is used for that login alone and never kept. The user must have
// passwordless sudo. A check logs in, pins the host key the first time, and marks the host ready
// or failed with why; a host key that changes later fails every check and every use. A host is
// named by its name, unique in the org across the org's and its spaces' hosts. Hosts are not
// changed: one is removed and added again.

import { ulid } from "ulid";

import { ServiceError } from "@/server/kernel/errors.ts";
import { silentChange } from "@/server/queue/notices.ts";
import type { Queue } from "@/server/queue/queue.ts";
import type { Transact } from "@/server/sync/sync.ts";
import type { Principal } from "@/server/orgs/identity.ts";
import type { Spaces } from "@/server/spaces/service.ts";
import { serialByKey } from "@/server/kernel/async.ts";
import type { Toolset } from "@/server/tools/registry.ts";
import {
  type EnvironmentHost,
  type EnvironmentHostList,
  newEnvironmentHostSchema,
  type NewEnvironmentHost,
  type ThreadWorkspaceList,
} from "@/shared/environments.ts";

import type { EnvironmentAdapter, HostTarget } from "./adapter.ts";
import { createCloser } from "./closing.ts";
import type { EnvironmentStore, HostRow } from "./store.ts";
import { workspaceToolset } from "./workspaces.ts";

const NOT_FOUND = "Host not found";
const ORG_ONLY = "Only the organization's owners can do this";
const KEY_WORKS = "Its key already works";
const NO_WORKSPACE = "Workspace not found";
// The most workspaces a page lists.
const WORKSPACE_LIMIT = 200;

export interface EnvironmentsOptions {
  store: EnvironmentStore;
  spaces: Pick<Spaces, "require" | "list">;
  queue: Pick<Queue, "enqueue">;
  transact: Transact;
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
    canInstallKey: row.status !== "ready",
  };
}

export function createEnvironments(options: EnvironmentsOptions) {
  const { store, spaces, adapter, queue, transact } = options;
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

  // Logs in to the host and checks its sudo, pinning its host key the first time.
  async function checkHost(id: string, target: HostTarget) {
    const result = await adapter.check(target);
    await store.checked(
      id,
      result.ok
        ? { status: "ready", error: null, hostKey: result.hostKey }
        : { status: "failed", error: result.error, hostKey: result.hostKey },
      now(),
    );
    return summary((await store.find(id))!);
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

  // The workspaces on the org's own hosts or a space's, each thread shown when the reader may
  // read its space.
  async function workspacesOn(
    orgId: string,
    spaceId: string | null,
    readable: (spaceId: string) => boolean,
  ): Promise<ThreadWorkspaceList> {
    const rows = await store.workspacesOn(orgId, spaceId, WORKSPACE_LIMIT);
    return {
      items: rows.map((row) => ({
        id: row.id,
        host: { id: row.hostId, name: row.hostName },
        thread: readable(row.threadSpaceId) ? { id: row.threadId, title: row.threadTitle } : null,
        status: row.status === "closing" ? "closing" : "open",
        openedAt: row.openedAt?.toISOString() ?? null,
      })),
      canClose: true,
    };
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

    async check(principal: Principal, id: string) {
      const host = await manageable(principal, id);
      return checkHost(host.id, (await store.targetOf(host.id))!);
    },

    // Installs the key of a host not ready with the login user's password, then checks with the
    // key, which must find the machine the password went to. An install that fails leaves the host
    // as it was.
    async installKey(principal: Principal, id: string, password: string) {
      const host = await manageable(principal, id);
      if (host.status === "ready") throw new ServiceError(409, KEY_WORKS);
      const target = (await store.targetOf(host.id))!;
      const result = await adapter.installKey(target, host.publicKey, password);
      if (!result.ok) throw new ServiceError(502, result.error);
      return checkHost(host.id, { ...target, hostKey: target.hostKey ?? result.hostKey });
    },

    // The workspaces on the org's own hosts, for its owners.
    async orgWorkspaces(principal: Principal): Promise<ThreadWorkspaceList> {
      if (principal.role !== "owner") throw new ServiceError(403, ORG_ONLY);
      const readable = new Set(
        (await spaces.list(principal)).filter((space) => space.role).map((space) => space.id),
      );
      return workspacesOn(principal.orgId, null, (id) => readable.has(id));
    },

    // The workspaces on a space's own hosts, for those who manage it.
    async spaceWorkspaces(principal: Principal, spaceId: string): Promise<ThreadWorkspaceList> {
      const space = await spaces.require(principal, spaceId, "manage");
      // One who manages it as the org's owner, without a role in it, does not read its threads.
      const readable = space.role !== null;
      return workspacesOn(space.orgId, space.id, () => readable);
    },

    // Closes a workspace for one who manages its host: its thread is told once, in the write that
    // marks it closing, without waking its agent; the user is deleted now or, when the host does
    // not answer, by the sweep.
    async closeWorkspace(principal: Principal, id: string) {
      const workspace = await store.workspace(id);
      if (!workspace || workspace.orgId !== principal.orgId) {
        throw new ServiceError(404, NO_WORKSPACE);
      }
      await manageable(principal, workspace.hostId);
      const { threadId } = workspace;
      await transact(async () => {
        if (!(await store.closing(workspace.id)) || !threadId) return;
        const found = await store.person(principal.userId);
        const who = found?.name ?? "Someone";
        await queue.enqueue(
          threadId,
          {
            kind: "notice",
            notice: silentChange(
              threadId,
              who,
              `${who} closed this thread's workspace on ${workspace.hostName}; its user and files are deleted`,
              undefined,
              {
                kind: "person",
                userId: principal.userId,
                name: who,
                ...(found?.handle && { handle: found.handle }),
              },
            ),
          },
          { origin: { kind: "person", id: principal.userId } },
        );
      });
      const closed = await closer.close(workspace);
      return { status: closed === "closed" ? ("closed" as const) : ("closing" as const) };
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
