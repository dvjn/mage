// Hosts and workspaces in their tables. A host's private key is sealed here, bound to the host,
// and opened only to reach it.

import { and, asc, eq, isNull, or } from "drizzle-orm";

import type { Cipher } from "@/server/kernel/cipher.ts";
import type { Db } from "@/server/db/db.ts";

import type { HostTarget } from "./adapter.ts";
import { environmentHost, threadWorkspace, workspaceMachine } from "./schema.ts";

export interface HostRow {
  id: string;
  orgId: string;
  spaceId: string | null;
  name: string;
  description: string;
  address: string;
  port: number;
  login: string;
  publicKey: string;
  hostKey: string | null;
  status: "pending" | "ready" | "failed";
  error: string | null;
  checkedAt: Date | null;
  createdAt: Date;
}

export interface NewHost {
  id: string;
  orgId: string;
  spaceId: string | null;
  name: string;
  description: string;
  address: string;
  port: number;
  login: string;
  publicKey: string;
  privateKey: string;
  createdBy: string;
}

export interface WorkspaceRow {
  id: string;
  threadId: string;
  hostId: string;
  username: string;
  home: string | null;
  status: "opening" | "open";
}

const hostColumns = {
  id: environmentHost.id,
  orgId: environmentHost.organizationId,
  spaceId: environmentHost.spaceId,
  name: environmentHost.name,
  description: environmentHost.description,
  address: environmentHost.address,
  port: environmentHost.port,
  login: environmentHost.login,
  publicKey: environmentHost.publicKey,
  hostKey: environmentHost.hostKey,
  status: environmentHost.status,
  error: environmentHost.error,
  checkedAt: environmentHost.checkedAt,
  createdAt: environmentHost.createdAt,
};

const workspaceColumns = {
  id: threadWorkspace.id,
  threadId: threadWorkspace.threadId,
  hostId: threadWorkspace.hostId,
  username: threadWorkspace.username,
  home: threadWorkspace.home,
  status: threadWorkspace.status,
};

// What a sealed key is bound to, so one host's key never opens as another's.
const contextOf = (hostId: string) => `environment_host:${hostId}`;

export type EnvironmentStore = ReturnType<typeof createEnvironmentStore>;

export function createEnvironmentStore(db: Db, cipher: Cipher) {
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

    async find(id: string): Promise<HostRow | null> {
      const [row] = await db
        .select(hostColumns)
        .from(environmentHost)
        .where(eq(environmentHost.id, id))
        .limit(1);
      return row ?? null;
    },

    // The org's own hosts, or a space's own.
    async listed(orgId: string, spaceId: string | null): Promise<HostRow[]> {
      return db
        .select(hostColumns)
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
        .select({
          address: environmentHost.address,
          port: environmentHost.port,
          login: environmentHost.login,
          hostKey: environmentHost.hostKey,
          keyVersion: environmentHost.keyVersion,
          sealedKey: environmentHost.sealedKey,
        })
        .from(environmentHost)
        .where(eq(environmentHost.id, id))
        .limit(1);
      if (!row) return null;
      const { keyVersion, sealedKey, ...target } = row;
      const privateKey = cipher.open({ keyVersion, data: sealedKey }, contextOf(id)).toString();
      return { ...target, privateKey };
    },

    // Keeps what a check found, pinning the host key it saw where none was. A check that saw a key
    // other than the one pinned meanwhile, as by a check that raced it, changes nothing.
    async checked(
      id: string,
      result: { status: "ready" | "failed"; error: string | null; hostKey?: string },
      at: Date,
    ) {
      await db
        .update(environmentHost)
        .set({
          status: result.status,
          error: result.error,
          checkedAt: at,
          ...(result.hostKey && { hostKey: result.hostKey }),
        })
        .where(
          and(
            eq(environmentHost.id, id),
            result.hostKey
              ? or(isNull(environmentHost.hostKey), eq(environmentHost.hostKey, result.hostKey))
              : undefined,
          ),
        );
    },

    async remove(id: string) {
      await db.delete(environmentHost).where(eq(environmentHost.id, id));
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

    // The thread's workspace on the host, made opening when it has none.
    async openingOn(input: {
      id: string;
      threadId: string;
      hostId: string;
      username: string;
    }): Promise<WorkspaceRow> {
      await db
        .insert(threadWorkspace)
        .values({ ...input, status: "opening" })
        .onConflictDoNothing();
      const [row] = await db
        .select(workspaceColumns)
        .from(threadWorkspace)
        .where(
          and(
            eq(threadWorkspace.threadId, input.threadId),
            eq(threadWorkspace.hostId, input.hostId),
          ),
        );
      return row!;
    },

    async opened(id: string, home: string, at: Date) {
      await db
        .update(threadWorkspace)
        .set({ ...workspaceMachine.to("open"), home, openedAt: at })
        .where(
          and(eq(threadWorkspace.id, id), workspaceMachine.from("open", threadWorkspace.status)),
        );
    },

    // Drops a workspace whose user could not be made, so the thread may open one elsewhere.
    async abandon(id: string) {
      await db
        .delete(threadWorkspace)
        .where(and(eq(threadWorkspace.id, id), eq(threadWorkspace.status, "opening")));
    },
  };
}
