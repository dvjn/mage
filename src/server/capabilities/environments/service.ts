// Hosts: machines an org's owners add for all its spaces, or a space's managers for that space
// alone, for agents to work on. Mage makes each host's keypair and keeps the private key sealed;
// the public key is authorized for the host's login user by hand, or by Mage logging in once with
// that user's password, which is used for that login alone and never kept. Workspaces run as that
// user. Adding one starts with a draft, held for an hour for the person adding it: the keypair,
// whose public key they authorize on the machine. The host is added with it only once its key
// logs in there and the workspace folder can be made, ready, with the host key it answered with
// pinned from then on; until then nothing is kept, and a failure is told at what it was about. A
// check of a host logs in and marks it ready or failed with why; a host key that changes fails
// every check and every use, and the agent meeting it marks the host failed at once; its managers
// may then accept the key it presented, once they compared its fingerprint. A check also
// makes sure the login user can make and write the host's workspace folder. A host is named by
// its name, unique in the org across the org's and its spaces' hosts. A host's name, description
// and workspace folder change, the folder for new workspaces, and its host key once accepted;
// where it is and who logs in there do not, so for that one is removed and added again.

import { createHash } from "node:crypto";

import { ulid } from "ulid";

import { ServiceError } from "@/server/platform/kernel/errors.ts";
import { silentChange } from "@/server/journal/notices/index.ts";
import type { Queue } from "@/server/queue/queue.ts";
import type { Transact } from "@/server/platform/sync/sync.ts";
import type { Principal } from "@/server/platform/identity.ts";
import type { Spaces } from "@/server/tenancy/spaces/index.ts";
import { serialByKey } from "@/server/platform/kernel/async.ts";
import type { ThreadLog } from "@/server/journal/log/index.ts";
import type { Toolset } from "@/server/capabilities/tools/registry.ts";
import {
  DEFAULT_WORKSPACE_FOLDER,
  type EnvironmentHost,
  type EnvironmentHostList,
  type DraftPassword,
  draftPasswordSchema,
  type HostDraft,
  type HostChanges,
  type HostKeyPrint,
  type HostRemoval,
  hostRemovalSchema,
  hostChangesSchema,
  newEnvironmentHostSchema,
  type NewEnvironmentHost,
  type ThreadWorkspaceList,
} from "@/shared/environments.ts";

import {
  type CheckResult,
  type EnvironmentAdapter,
  HostError,
  type HostTarget,
} from "./adapter.ts";
import { createCloser } from "./closing.ts";
import type { EnvironmentStore, ListedHostRow, WorkspaceRow } from "./store.ts";
import { workspaceToolset } from "./workspaces.ts";

const NOT_FOUND = "Environment not found";
// What a thread is told when its workspace is closed: with its folder being deleted, or kept.
const CLOSING = "Closing this workspace. Its files are being deleted.";
const CLOSED_KEPT = "This workspace was closed. Its files stay on the machine.";
const ORG_ONLY = "Only the organization's owners can do this";
const KEY_WORKS = "Its key already works";
const NO_WORKSPACE = "Workspace not found";
const NO_DRAFT = "This key expired. Copy the new one and add again.";
const KEY_UNCHANGED = "Its host key didn't change";
const KEY_MOVED = "The host key changed again. Compare the new one.";

function nameTaken(name: string) {
  return new ServiceError(409, `An environment named ${name} is already here`, { field: "name" });
}

// How long a host being added is held.
const DRAFT_TTL_MS = 60 * 60 * 1000;
// The most workspaces a page lists.
const WORKSPACE_LIMIT = 200;
// The most times a removal reads a host's workspaces before giving up on workspaces still being
// opened there: once to clean them up, once to delete the host, and again for those opened since.
const REMOVAL_ROUNDS = 6;

// A workspace was opened on a host as it was being deleted, which undoes the deleting.
class OpenedMeanwhile extends Error {}

export interface EnvironmentsOptions {
  store: EnvironmentStore;
  spaces: Pick<Spaces, "require" | "list">;
  queue: Pick<Queue, "enqueue">;
  // Holds threads' rows for a write to their workspaces, which takes them first.
  log: Pick<ThreadLog, "write">;
  transact: Transact;
  adapter: EnvironmentAdapter;
  generateKeypair: () => { privateKey: string; publicKey: string };
  now?: () => Date;
}

export type Environments = ReturnType<typeof createEnvironments>;

// Host key types as ssh-keygen names them; ECDSA keys by their prefix.
const KEY_TYPES: Record<string, string> = {
  "ssh-ed25519": "ED25519",
  "ssh-rsa": "RSA",
  "ssh-dss": "DSA",
};

// A `<type> <base64>` host key as ssh-keygen prints it: ED25519 and SHA256:<unpadded base64>.
function printOf(hostKey: string): HostKeyPrint {
  const [type = "", blob = ""] = hostKey.split(" ");
  const digest = createHash("sha256").update(Buffer.from(blob, "base64")).digest("base64");
  return {
    type: KEY_TYPES[type] ?? (type.startsWith("ecdsa-") ? "ECDSA" : type.toUpperCase()),
    fingerprint: `SHA256:${digest.replace(/=+$/, "")}`,
  };
}

// The key a failed host presented in place of its pinned one, which may be accepted.
const presentedOf = (row: ListedHostRow) => (row.status === "failed" ? row.presentedHostKey : null);

function summary(row: ListedHostRow): EnvironmentHost {
  const presented = presentedOf(row);
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    description: row.description,
    address: row.address,
    port: row.port,
    login: row.login,
    workspaceFolder: row.workspaceFolder,
    publicKey: row.publicKey,
    status: row.status,
    error: row.error,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    canInstallKey: row.status !== "ready",
    canAcceptHostKey: presented !== null,
    hostKeyChange: presented
      ? { old: row.hostKey ? printOf(row.hostKey) : null, new: printOf(presented) }
      : null,
    workspaces: row.workspaces,
  };
}

export function createEnvironments(options: EnvironmentsOptions) {
  const { store, spaces, adapter, queue, log, transact } = options;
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

  // Keeps how the host answered, as its status: by a check, or by a use that found it failed.
  async function answered(id: string, result: CheckResult) {
    await store.checked(
      id,
      result.ok
        ? { status: "ready", error: null, hostKey: result.hostKey }
        : {
            status: "failed",
            error: result.error,
            hostKey: result.hostKey,
            presentedKey: result.presentedKey,
          },
      now(),
    );
  }

  // Runs the work in one transaction holding the threads' rows, taken before any workspace's as
  // deleting a thread takes them, so the two never wait on each other.
  async function holdingThreads(threadIds: string[], work: () => Promise<void>) {
    const [first, ...rest] = threadIds;
    if (first) await log.write(first, work, undefined, rest);
    else await transact(work);
  }

  // Tells each thread, without waking its agent, that the person closed its workspace.
  async function tellClosing(principal: Principal, threadIds: string[], text = CLOSING) {
    if (threadIds.length === 0) return;
    const found = await store.person(principal.userId);
    const who = found?.name ?? "Someone";
    const actor = {
      kind: "person" as const,
      userId: principal.userId,
      name: who,
      ...(found?.handle && { handle: found.handle }),
    };
    // In id order, as the threads' rows are locked.
    for (const threadId of [...threadIds].sort()) {
      await queue.enqueue(
        threadId,
        {
          kind: "notice",
          notice: silentChange(threadId, who, text, undefined, actor),
        },
        { origin: { kind: "person", id: principal.userId } },
      );
    }
  }

  // Logs in to the host and checks its workspace folder, pinning its host key the first time.
  async function checkHost(id: string, target: HostTarget) {
    await answered(id, await adapter.check(target));
    return summary((await store.find(id))!);
  }

  // Those who may add a host to the org, or to the space when one is given.
  async function mayAdd(principal: Principal, spaceId: string | null) {
    if (spaceId) await spaces.require(principal, spaceId, "manage");
    else if (principal.role !== "owner") throw new ServiceError(403, ORG_ONLY);
  }

  // The keypair for the person adding a host there: the one they were given while it lasts,
  // held for longer, or a new one.
  async function startDraft(principal: Principal, spaceId: string | null): Promise<HostDraft> {
    await mayAdd(principal, spaceId);
    const expiresAt = new Date(now().getTime() + DRAFT_TTL_MS);
    const held = await store.heldDraft(
      principal.orgId,
      spaceId,
      principal.userId,
      now(),
      expiresAt,
    );
    if (held) return { ...held, canInstallKey: true };
    const keypair = options.generateKeypair();
    const id = ulid();
    await store.createDraft(
      { id, orgId: principal.orgId, spaceId, createdBy: principal.userId, ...keypair, expiresAt },
      now(),
    );
    return { id, publicKey: keypair.publicKey, canInstallKey: true };
  }

  // The principal's own draft, while it lasts.
  async function ownDraft(principal: Principal, id: string) {
    const draft = await store.draft(id, now());
    if (!draft || draft.createdBy !== principal.userId || draft.orgId !== principal.orgId) {
      throw new ServiceError(404, NO_DRAFT, { field: "key" });
    }
    return draft;
  }

  // Why adding failed, at the field it is about: the machine's address and port when it did not
  // answer, the key when it refused it, the folder when it cannot be made there.
  function refusal(result: Extract<CheckResult, { ok: false }>, at: HostTarget) {
    switch (result.failure) {
      case "unreachable":
        return new ServiceError(502, `No answer from ${at.address} on port ${at.port}`, {
          field: "connection",
        });
      case "refused":
        return new ServiceError(502, `${at.address} refused this key for ${at.login}`, {
          field: "key",
        });
      case "folder":
        return new ServiceError(502, result.error, { field: "workspaceFolder" });
      default:
        return new ServiceError(502, result.error, { field: "connection" });
    }
  }

  // Adds the host with its draft's keypair once the key logs in there and the workspace folder can
  // be made, pinning the host key it answered with, which must be the one pinned when the key was
  // installed there with a password; the draft is then gone.
  async function add(principal: Principal, spaceId: string | null, input: NewEnvironmentHost) {
    await mayAdd(principal, spaceId);
    const { draftId, ...fields } = newEnvironmentHostSchema.parse(input);
    const draft = await ownDraft(principal, draftId);
    if (draft.spaceId !== spaceId) throw new ServiceError(404, NO_DRAFT, { field: "key" });
    const pin = draft.pinned;
    const pinnedHere = pin?.address === fields.address && pin.port === fields.port;
    const target: HostTarget = {
      address: fields.address,
      port: fields.port,
      login: fields.login,
      workspaceFolder: fields.workspaceFolder,
      privateKey: draft.privateKey,
      hostKey: pinnedHere ? pin.hostKey : null,
    };
    const result = await adapter.check(target);
    if (!result.ok) throw refusal(result, target);
    const row = await store.create({
      id: ulid(),
      orgId: principal.orgId,
      spaceId,
      ...fields,
      hostKey: result.hostKey,
      publicKey: draft.publicKey,
      privateKey: draft.privateKey,
      createdBy: principal.userId,
    });
    if (!row) throw nameTaken(fields.name);
    await store.checked(row.id, { status: "ready", error: null, hostKey: result.hostKey }, now());
    await store.dropDraft(draft.id);
    return summary((await store.find(row.id))!);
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

    draftForOrg(principal: Principal) {
      return startDraft(principal, null);
    },

    draftForSpace(principal: Principal, spaceId: string) {
      return startDraft(principal, spaceId);
    },

    // Installs a draft's key with the login user's password, on the machine about to be added,
    // which adding then logs in to with the key, at the host key it presented here. A refused
    // install leaves the draft as it was.
    async installDraftKey(principal: Principal, id: string, input: DraftPassword) {
      const { password, ...where } = draftPasswordSchema.parse(input);
      const draft = await ownDraft(principal, id);
      await mayAdd(principal, draft.spaceId);
      const target: HostTarget = {
        ...where,
        workspaceFolder: DEFAULT_WORKSPACE_FOLDER,
        privateKey: draft.privateKey,
        hostKey: null,
      };
      const result = await adapter.installKey(target, draft.publicKey, password);
      if (!result.ok) throw new ServiceError(502, result.error, { field: "password" });
      if (result.hostKey) {
        await store.pinDraft(draft.id, {
          hostKey: result.hostKey,
          address: where.address,
          port: where.port,
        });
      }
      return { ok: true };
    },

    // Renames or redescribes the host, under the same rules as adding it. A new workspace folder
    // is checked on the host, as the login user must be able to write there; open workspaces stay
    // where they are.
    async update(principal: Principal, id: string, input: HostChanges) {
      const host = await manageable(principal, id);
      const { workspaceFolder, ...details } = hostChangesSchema.parse(input);
      if (details.name !== undefined || details.description !== undefined) {
        if (!(await store.setDetails(host.id, details))) throw nameTaken(details.name!);
      }
      if (workspaceFolder === undefined) return summary((await store.find(host.id))!);
      await store.setWorkspaceFolder(host.id, workspaceFolder);
      return checkHost(host.id, (await store.targetOf(host.id))!);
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

    // Pins the host key a host failed on in place of its pinned one, when it is still the one
    // whose fingerprint the person confirmed, then checks the host with it.
    async acceptHostKey(principal: Principal, id: string, fingerprint: string) {
      const host = await manageable(principal, id);
      const presented = presentedOf(host);
      if (!presented) throw new ServiceError(409, KEY_UNCHANGED);
      if (printOf(presented).fingerprint !== fingerprint) throw new ServiceError(409, KEY_MOVED);
      if (!(await store.acceptHostKey(host.id, presented))) {
        throw new ServiceError(409, KEY_MOVED);
      }
      return checkHost(host.id, (await store.targetOf(host.id))!);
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
    // marks it closing, without waking its agent; its folder is deleted now or, when the host
    // does not answer, by the sweep.
    async closeWorkspace(principal: Principal, id: string) {
      const workspace = await store.workspace(id);
      if (!workspace || workspace.orgId !== principal.orgId) {
        throw new ServiceError(404, NO_WORKSPACE);
      }
      await manageable(principal, workspace.hostId);
      const { threadId } = workspace;
      await holdingThreads(threadId ? [threadId] : [], async () => {
        if (!(await store.closing(workspace.id)) || !threadId) return;
        await tellClosing(principal, [threadId]);
      });
      const closed = await closer.close(workspace);
      return { status: closed === "closed" ? ("closed" as const) : ("closing" as const) };
    },

    // Removes a host, closing its workspaces: their folders are deleted on the machine first
    // unless kept there. A machine that stops answering leaves the host, with the workspaces whose
    // folders it deleted closed and the rest as they were. Each thread is told, as by a close, that
    // its folder was deleted, or that it stays, even one whose workspace was closing. A workspace
    // opened on it meanwhile keeps the host from being deleted until it is cleaned up or kept with
    // the rest, in another round; one still being opened as the host goes is deleted by its opener.
    async remove(principal: Principal, id: string, input: HostRemoval = {}) {
      const host = await manageable(principal, id);
      const { workspaces } = hostRemovalSchema.parse(input);
      const target = workspaces === "clean" ? await store.targetOf(id) : null;
      const threadsOf = (rows: WorkspaceRow[]) =>
        rows.flatMap((row) => (row.threadId ? [row.threadId] : []));
      // The workspaces whose folders this deleted, as they were then: one that moved since, as
      // from opening to open with its folder made, is deleted again.
      const deleted = new Map<string, WorkspaceRow>();
      const done = (row: WorkspaceRow) => deleted.get(row.id)?.status === row.status;
      for (let round = 0; round < REMOVAL_ROUNDS; round += 1) {
        const rows = await store.workspacesOnHost(id);
        if (!rows) return;
        const left = rows.filter((row) => !done(row));
        if (target && left.length > 0) {
          try {
            for (const row of left) {
              await adapter.destroyWorkspace(target, { id: row.id, path: row.path });
              deleted.set(row.id, row);
            }
          } catch (err) {
            if (!(err instanceof HostError)) throw err;
            const ids = [...deleted.keys()];
            await holdingThreads(threadsOf([...deleted.values()]), async () => {
              await tellClosing(principal, threadsOf(await store.closingAll(ids)));
              await store.closed(ids);
            });
            throw new ServiceError(
              502,
              `${host.name} didn't answer, so its workspaces weren't cleaned up.`,
              { field: "workspaces" },
            );
          }
          continue;
        }
        try {
          await holdingThreads(threadsOf(rows), async () => {
            const cleaned = rows.filter((row) => done(row) && row.status !== "closing");
            await tellClosing(principal, threadsOf(cleaned));
            await tellClosing(principal, threadsOf(left), CLOSED_KEPT);
            // A workspace opened since they were read undoes the telling; all is read again.
            if (
              !(await store.remove(
                id,
                rows.map((row) => row.id),
              ))
            )
              throw new OpenedMeanwhile();
          });
          return;
        } catch (err) {
          if (!(err instanceof OpenedMeanwhile)) throw err;
        }
      }
      throw new ServiceError(
        409,
        `Workspaces kept opening on ${host.name} as it was removed. Try again.`,
        { field: "workspaces" },
      );
    },

    // Closes the workspaces of deleted threads and those a host did not answer for; answers how
    // many it closed.
    sweep() {
      return closer.sweep();
    },

    toolset(): Toolset {
      return workspaceToolset({
        store,
        adapter,
        serial,
        closer,
        now,
        failed: (hostId, error) =>
          answered(hostId, { ok: false, error: error.message, presentedKey: error.presented }),
      });
    },
  };
}
