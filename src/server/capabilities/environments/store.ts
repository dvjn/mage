// Hosts and workspaces in their tables. A host's private key is sealed here, bound to the host,
// and opened only to reach it.

import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";

import type { Cipher } from "@/server/platform/kernel/index.ts";
import { errorCodeOf, type Db } from "@/server/platform/db/index.ts";
import { user, userHandle } from "@/server/tenancy/orgs/schema.ts";
import { thread } from "@/server/journal/thread/schema.ts";
import type { SettingScope } from "@/server/tenancy/spaces/index.ts";

import type { HostTarget } from "./adapter.ts";
import {
  environmentHost,
  environmentHostDraft,
  threadWorkspace,
  workspaceMachine,
} from "./schema.ts";

export interface HostRow {
  id: string;
  orgId: string;
  spaceId: string | null;
  name: string;
  description: string;
  address: string;
  port: number;
  login: string;
  workspaceFolder: string;
  publicKey: string;
  hostKey: string | null;
  // The host key it failed on in place of the pinned one, when its last answer was that.
  presentedHostKey: string | null;
  status: "pending" | "ready" | "failed";
  error: string | null;
  checkedAt: Date | null;
  createdAt: Date;
}

export type ListedHostRow = HostRow & { workspaces: number };

export interface NewHost {
  id: string;
  orgId: string;
  spaceId: string | null;
  name: string;
  description: string;
  address: string;
  port: number;
  login: string;
  // The default when not given.
  workspaceFolder?: string;
  // Pinned from the start when the host was reached before it was added.
  hostKey?: string;
  publicKey: string;
  privateKey: string;
  createdBy: string;
}

export interface NewDraft {
  id: string;
  orgId: string;
  spaceId: string | null;
  createdBy: string;
  publicKey: string;
  privateKey: string;
  expiresAt: Date;
}

// A host being added, its key opened to reach it.
export interface DraftRow {
  id: string;
  orgId: string;
  spaceId: string | null;
  createdBy: string;
  publicKey: string;
  privateKey: string;
  // The host key pinned where the key was installed with a password.
  pinned: DraftPin | null;
}

export interface DraftPin {
  hostKey: string;
  address: string;
  port: number;
}

export interface WorkspaceRow {
  id: string;
  // Null once its thread is deleted.
  threadId: string | null;
  hostId: string;
  // Null until its folder is made.
  path: string | null;
  status: "opening" | "open" | "closing";
}

// What Postgres answers a write a unique index refuses, one a foreign key refuses, and a delete
// of a row others still refer to.
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const RESTRICT_VIOLATION = "23001";

const hostColumns = {
  id: environmentHost.id,
  orgId: environmentHost.organizationId,
  spaceId: environmentHost.spaceId,
  name: environmentHost.name,
  description: environmentHost.description,
  address: environmentHost.address,
  port: environmentHost.port,
  login: environmentHost.login,
  workspaceFolder: environmentHost.workspaceFolder,
  publicKey: environmentHost.publicKey,
  hostKey: environmentHost.hostKey,
  presentedHostKey: environmentHost.presentedHostKey,
  status: environmentHost.status,
  error: environmentHost.error,
  checkedAt: environmentHost.checkedAt,
  createdAt: environmentHost.createdAt,
};

// A host's columns with how many threads have workspaces on it, open or being opened.
// Named in full: in a select from one table, drizzle leaves its columns unqualified, which the
// subquery would read as its own.
const listedColumns = {
  ...hostColumns,
  workspaces: sql<number>`(
    select count(*) from thread_workspace w
    where w.host_id = environment_host.id
      and w.thread_id is not null
      and w.status in ('opening', 'open')
  )`.mapWith(Number),
};

const workspaceColumns = {
  id: threadWorkspace.id,
  threadId: threadWorkspace.threadId,
  hostId: threadWorkspace.hostId,
  path: threadWorkspace.path,
  status: threadWorkspace.status,
};

// What a sealed key is bound to, so one host's key never opens as another's.
const contextOf = (hostId: string) => `environment_host:${hostId}`;
const draftContextOf = (draftId: string) => `environment_host_draft:${draftId}`;

// What reaching a host takes, its key still sealed.
const targetColumns = {
  address: environmentHost.address,
  port: environmentHost.port,
  login: environmentHost.login,
  hostKey: environmentHost.hostKey,
  workspaceFolder: environmentHost.workspaceFolder,
  keyVersion: environmentHost.keyVersion,
  sealedKey: environmentHost.sealedKey,
};

// Deletes the workspaces on the org's hosts, or on the space's, in the write that deletes the org or
// the space, as tenancy's stores ask: their rows would keep the hosts from going.
export async function clearHosts(tx: Pick<Db, "select" | "delete">, at: SettingScope) {
  const hosts = tx
    .select({ id: environmentHost.id })
    .from(environmentHost)
    .where(
      "orgId" in at
        ? eq(environmentHost.organizationId, at.orgId)
        : eq(environmentHost.spaceId, at.spaceId),
    );
  await tx.delete(threadWorkspace).where(inArray(threadWorkspace.hostId, hosts));
}

export type EnvironmentStore = ReturnType<typeof createEnvironmentStore>;

export function createEnvironmentStore(db: Db, cipher: Cipher) {
  function opened(
    hostId: string,
    {
      keyVersion,
      sealedKey,
      ...target
    }: { keyVersion: number; sealedKey: Buffer } & Omit<HostTarget, "privateKey">,
  ): HostTarget {
    const privateKey = cipher.open({ keyVersion, data: sealedKey }, contextOf(hostId)).toString();
    return { ...target, privateKey };
  }

  return {
    // The new host, or null when the org has one of its name already.
    async create(input: NewHost): Promise<HostRow | null> {
      const { orgId, privateKey, ...rest } = input;
      const sealed = cipher.seal(Buffer.from(privateKey), contextOf(input.id));
      const [row] = await db
        .insert(environmentHost)
        .values({
          ...rest,
          organizationId: orgId,
          keyVersion: sealed.keyVersion,
          sealedKey: sealed.data,
          status: "pending",
        })
        .onConflictDoNothing()
        .returning(hostColumns);
      return row ?? null;
    },

    // Drops the drafts that expired, then keeps the new one, its key sealed to it.
    async createDraft(input: NewDraft, now: Date) {
      const { orgId, privateKey, ...rest } = input;
      const sealed = cipher.seal(Buffer.from(privateKey), draftContextOf(input.id));
      await db.delete(environmentHostDraft).where(lt(environmentHostDraft.expiresAt, now));
      await db.insert(environmentHostDraft).values({
        ...rest,
        organizationId: orgId,
        keyVersion: sealed.keyVersion,
        sealedKey: sealed.data,
      });
    },

    // The person's latest draft where they add hosts, held until the given time; null when none
    // is left.
    async heldDraft(
      orgId: string,
      spaceId: string | null,
      createdBy: string,
      now: Date,
      expiresAt: Date,
    ): Promise<{ id: string; publicKey: string } | null> {
      const [row] = await db
        .select({ id: environmentHostDraft.id, publicKey: environmentHostDraft.publicKey })
        .from(environmentHostDraft)
        .where(
          and(
            eq(environmentHostDraft.organizationId, orgId),
            spaceId
              ? eq(environmentHostDraft.spaceId, spaceId)
              : isNull(environmentHostDraft.spaceId),
            eq(environmentHostDraft.createdBy, createdBy),
            gt(environmentHostDraft.expiresAt, now),
          ),
        )
        .orderBy(desc(environmentHostDraft.expiresAt))
        .limit(1);
      if (!row) return null;
      await db
        .update(environmentHostDraft)
        .set({ expiresAt })
        .where(eq(environmentHostDraft.id, row.id));
      return row;
    },

    // The draft while it has not expired.
    async draft(id: string, now: Date): Promise<DraftRow | null> {
      const [row] = await db
        .select()
        .from(environmentHostDraft)
        .where(eq(environmentHostDraft.id, id))
        .limit(1);
      if (!row || row.expiresAt <= now) return null;
      const sealed = { keyVersion: row.keyVersion, data: row.sealedKey };
      return {
        id: row.id,
        orgId: row.organizationId,
        spaceId: row.spaceId,
        createdBy: row.createdBy,
        publicKey: row.publicKey,
        privateKey: cipher.open(sealed, draftContextOf(row.id)).toString(),
        pinned:
          row.hostKey && row.hostKeyAddress && row.hostKeyPort !== null
            ? { hostKey: row.hostKey, address: row.hostKeyAddress, port: row.hostKeyPort }
            : null,
      };
    },

    // Pins the host key the machine presented where the draft's key was installed.
    async pinDraft(id: string, pin: DraftPin) {
      await db
        .update(environmentHostDraft)
        .set({ hostKey: pin.hostKey, hostKeyAddress: pin.address, hostKeyPort: pin.port })
        .where(eq(environmentHostDraft.id, id));
    },

    async dropDraft(id: string) {
      await db.delete(environmentHostDraft).where(eq(environmentHostDraft.id, id));
    },

    async find(id: string): Promise<ListedHostRow | null> {
      const [row] = await db
        .select(listedColumns)
        .from(environmentHost)
        .where(eq(environmentHost.id, id))
        .limit(1);
      return row ?? null;
    },

    // The org's own hosts, or a space's own.
    async listed(orgId: string, spaceId: string | null): Promise<ListedHostRow[]> {
      return db
        .select(listedColumns)
        .from(environmentHost)
        .where(
          and(
            eq(environmentHost.organizationId, orgId),
            spaceId ? eq(environmentHost.spaceId, spaceId) : isNull(environmentHost.spaceId),
          ),
        )
        .orderBy(asc(environmentHost.name));
    },

    // Every host a space may use, the org's and its own, ready or not.
    async usable(orgId: string, spaceId: string): Promise<HostRow[]> {
      return db
        .select(hostColumns)
        .from(environmentHost)
        .where(
          and(
            eq(environmentHost.organizationId, orgId),
            or(isNull(environmentHost.spaceId), eq(environmentHost.spaceId, spaceId)),
          ),
        )
        .orderBy(asc(environmentHost.name));
    },

    // How the adapter reaches the host, its key opened.
    async targetOf(id: string): Promise<HostTarget | null> {
      const [row] = await db
        .select(targetColumns)
        .from(environmentHost)
        .where(eq(environmentHost.id, id))
        .limit(1);
      return row ? opened(id, row) : null;
    },

    // Keeps what a check found, pinning the host key it saw where none was, and the key presented
    // in place of the pinned one when it failed on that. A check that saw a key other than the one
    // pinned meanwhile, as by a check that raced it, changes nothing; nor does a failure on a key
    // that was accepted meanwhile.
    async checked(
      id: string,
      result: {
        status: "ready" | "failed";
        error: string | null;
        hostKey?: string;
        presentedKey?: string;
      },
      at: Date,
    ) {
      await db
        .update(environmentHost)
        .set({
          status: result.status,
          error: result.error,
          checkedAt: at,
          presentedHostKey: result.presentedKey ?? null,
          ...(result.hostKey && { hostKey: result.hostKey }),
        })
        .where(
          and(
            eq(environmentHost.id, id),
            result.hostKey
              ? or(isNull(environmentHost.hostKey), eq(environmentHost.hostKey, result.hostKey))
              : undefined,
            result.presentedKey ? ne(environmentHost.hostKey, result.presentedKey) : undefined,
          ),
        );
    },

    // Pins the key the host presented in place of its pinned one, answering whether it was still
    // the one presented.
    async acceptHostKey(id: string, presented: string): Promise<boolean> {
      const moved = await db
        .update(environmentHost)
        .set({ hostKey: presented, presentedHostKey: null })
        .where(and(eq(environmentHost.id, id), eq(environmentHost.presentedHostKey, presented)))
        .returning({ id: environmentHost.id });
      return moved.length > 0;
    },

    // Renames or redescribes the host; false, with nothing changed, when another host of the org
    // has the new name whatever its case, as the name's unique index holds.
    async setDetails(id: string, details: { name?: string | undefined; description?: string }) {
      try {
        await db.update(environmentHost).set(details).where(eq(environmentHost.id, id));
        return true;
      } catch (err) {
        if (errorCodeOf(err) === UNIQUE_VIOLATION) return false;
        throw err;
      }
    },

    // Where the host's new workspaces are made.
    async setWorkspaceFolder(id: string, workspaceFolder: string) {
      await db.update(environmentHost).set({ workspaceFolder }).where(eq(environmentHost.id, id));
    },

    // Every workspace on the host, its thread's or a deleted thread's, in any state. Null when the
    // host is gone.
    async workspacesOnHost(id: string): Promise<WorkspaceRow[] | null> {
      const [host] = await db
        .select({ id: environmentHost.id })
        .from(environmentHost)
        .where(eq(environmentHost.id, id));
      if (!host) return null;
      return db
        .select(workspaceColumns)
        .from(threadWorkspace)
        .where(eq(threadWorkspace.hostId, id))
        .orderBy(asc(threadWorkspace.id));
    },

    // Deletes the workspaces given, then the host; false, with neither deleted, when the host has
    // others, as one opened on it since they were read.
    async remove(id: string, workspaceIds: string[]): Promise<boolean> {
      try {
        await db.transaction(async () => {
          if (workspaceIds.length > 0) {
            await db.delete(threadWorkspace).where(inArray(threadWorkspace.id, workspaceIds));
          }
          await db.delete(environmentHost).where(eq(environmentHost.id, id));
        });
        return true;
      } catch (err) {
        if (errorCodeOf(err) === RESTRICT_VIOLATION) return false;
        throw err;
      }
    },

    // The thread's workspaces, with their hosts' names and states.
    async workspacesOf(
      threadId: string,
    ): Promise<(WorkspaceRow & { hostName: string; hostStatus: HostRow["status"] })[]> {
      return db
        .select({
          ...workspaceColumns,
          hostName: environmentHost.name,
          hostStatus: environmentHost.status,
        })
        .from(threadWorkspace)
        .innerJoin(environmentHost, eq(environmentHost.id, threadWorkspace.hostId))
        .where(eq(threadWorkspace.threadId, threadId))
        .orderBy(asc(threadWorkspace.createdAt));
    },

    // The thread's workspace on the host, made opening at the path when it has none; null when
    // the host, or the thread, is gone. A removal of the host under way sees it, or fails to
    // delete the host for it.
    async openingOn(input: {
      id: string;
      threadId: string;
      hostId: string;
      path: string;
    }): Promise<WorkspaceRow | null> {
      try {
        await db
          .insert(threadWorkspace)
          .values({ ...input, status: "opening" })
          .onConflictDoNothing();
      } catch (err) {
        if (errorCodeOf(err) === FOREIGN_KEY_VIOLATION) return null;
        throw err;
      }
      // Gone when the host was removed since.
      const [row] = await db
        .select(workspaceColumns)
        .from(threadWorkspace)
        .where(
          and(
            eq(threadWorkspace.threadId, input.threadId),
            eq(threadWorkspace.hostId, input.hostId),
          ),
        );
      return row ?? null;
    },

    // Marks the workspace open at the path its folder was made at; false when it was closed, or
    // its host removed, meanwhile.
    async opened(id: string, path: string, at: Date): Promise<boolean> {
      const moved = await db
        .update(threadWorkspace)
        .set({ ...workspaceMachine.to("open"), path, openedAt: at })
        .where(
          and(eq(threadWorkspace.id, id), workspaceMachine.from("open", threadWorkspace.status)),
        )
        .returning({ id: threadWorkspace.id });
      return moved.length > 0;
    },

    // The open and closing workspaces of threads on the org's own hosts, or a space's own, newest
    // opened first, with their hosts and threads.
    async workspacesOn(orgId: string, spaceId: string | null, limit: number) {
      return db
        .select({
          id: threadWorkspace.id,
          status: threadWorkspace.status,
          openedAt: threadWorkspace.openedAt,
          hostId: environmentHost.id,
          hostName: environmentHost.name,
          threadId: thread.id,
          threadTitle: thread.title,
          threadSpaceId: thread.spaceId,
        })
        .from(threadWorkspace)
        .innerJoin(environmentHost, eq(environmentHost.id, threadWorkspace.hostId))
        .innerJoin(thread, eq(thread.id, threadWorkspace.threadId))
        .where(
          and(
            eq(environmentHost.organizationId, orgId),
            spaceId ? eq(environmentHost.spaceId, spaceId) : isNull(environmentHost.spaceId),
            inArray(threadWorkspace.status, ["open", "closing"]),
          ),
        )
        .orderBy(desc(threadWorkspace.createdAt))
        .limit(limit);
    },

    // One workspace with its host's org and name.
    async workspace(id: string) {
      const [row] = await db
        .select({
          ...workspaceColumns,
          orgId: environmentHost.organizationId,
          hostName: environmentHost.name,
        })
        .from(threadWorkspace)
        .innerJoin(environmentHost, eq(environmentHost.id, threadWorkspace.hostId))
        .where(eq(threadWorkspace.id, id))
        .limit(1);
      return row ?? null;
    },

    // Whether the workspace is still open, for a call that failed as it was closed.
    async isOpen(id: string) {
      const [row] = await db
        .select({ status: threadWorkspace.status })
        .from(threadWorkspace)
        .where(eq(threadWorkspace.id, id))
        .limit(1);
      return row?.status === "open";
    },

    // A person's name and handle, as a notice names them.
    async person(userId: string) {
      const [row] = await db
        .select({ name: user.name, handle: userHandle.handle })
        .from(user)
        .leftJoin(userHandle, eq(userHandle.userId, user.id))
        .where(eq(user.id, userId))
        .limit(1);
      return row ?? null;
    },

    // Marks the workspace to be closed, answering whether this did; one closing already stays so.
    async closing(id: string): Promise<boolean> {
      const moved = await db
        .update(threadWorkspace)
        .set(workspaceMachine.to("close"))
        .where(
          and(eq(threadWorkspace.id, id), workspaceMachine.from("close", threadWorkspace.status)),
        )
        .returning({ id: threadWorkspace.id });
      return moved.length > 0;
    },

    // Marks the workspaces to be closed, answering those this did; those closing already stay so.
    async closingAll(ids: string[]): Promise<WorkspaceRow[]> {
      if (ids.length === 0) return [];
      return db
        .update(threadWorkspace)
        .set(workspaceMachine.to("close"))
        .where(
          and(
            inArray(threadWorkspace.id, ids),
            workspaceMachine.from("close", threadWorkspace.status),
          ),
        )
        .returning(workspaceColumns);
    },

    // Marks every workspace whose thread is gone to be closed.
    async orphaned() {
      await db
        .update(threadWorkspace)
        .set(workspaceMachine.to("close"))
        .where(
          and(
            isNull(threadWorkspace.threadId),
            workspaceMachine.from("close", threadWorkspace.status),
          ),
        );
    },

    // Closing workspaces not tried since the time, with how to reach their hosts.
    async closable(before: Date, limit: number) {
      const rows = await db
        .select({
          id: threadWorkspace.id,
          hostId: threadWorkspace.hostId,
          path: threadWorkspace.path,
          ...targetColumns,
        })
        .from(threadWorkspace)
        .innerJoin(environmentHost, eq(environmentHost.id, threadWorkspace.hostId))
        .where(
          and(
            eq(threadWorkspace.status, "closing"),
            or(isNull(threadWorkspace.closeTriedAt), lt(threadWorkspace.closeTriedAt, before)),
          ),
        )
        .orderBy(sql`${threadWorkspace.closeTriedAt} asc nulls first`, asc(threadWorkspace.id))
        .limit(limit);
      return rows.map(({ id, hostId, path, ...target }) => ({
        id,
        path,
        target: opened(hostId, target),
      }));
    },

    // Deletes closing workspaces whose folders are gone.
    async closed(ids: string[]) {
      if (ids.length === 0) return;
      await db
        .delete(threadWorkspace)
        .where(and(inArray(threadWorkspace.id, ids), eq(threadWorkspace.status, "closing")));
    },

    // Notes that closing them found their hosts not answering.
    async closeTried(ids: string[], at: Date) {
      if (ids.length === 0) return;
      await db
        .update(threadWorkspace)
        .set({ closeTriedAt: at })
        .where(and(inArray(threadWorkspace.id, ids), eq(threadWorkspace.status, "closing")));
    },

    // Drops a workspace whose folder could not be made, so the thread may open one elsewhere.
    async abandon(id: string) {
      await db
        .delete(threadWorkspace)
        .where(and(eq(threadWorkspace.id, id), eq(threadWorkspace.status, "opening")));
    },
  };
}
