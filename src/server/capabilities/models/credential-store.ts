// Credentials as JSON sealed by the cipher in the credential table, bound to their connection.

import { and, eq, inArray, sql } from "drizzle-orm";

import type { Cipher } from "@/server/platform/kernel/index.ts";
import type { Db } from "@/server/platform/db/index.ts";
import { leasesOn } from "@/server/platform/sync/index.ts";

import type { Credential, CredentialStore } from "./connections.ts";
import { credential } from "./schema.ts";

const leases = leasesOn(credential);

export function createCredentialStore(db: Db, cipher: Cipher): CredentialStore {
  function sealed(connectionId: string, value: Credential) {
    const { keyVersion, data } = cipher.seal(Buffer.from(JSON.stringify(value)), connectionId);
    return { keyVersion, sealed: data };
  }

  async function getMany(connectionIds: string[]): Promise<Map<string, Credential>> {
    if (connectionIds.length === 0) return new Map();
    const rows = await db
      .select({
        connectionId: credential.connectionId,
        keyVersion: credential.keyVersion,
        data: credential.sealed,
      })
      .from(credential)
      .where(inArray(credential.connectionId, connectionIds));
    return new Map(
      rows.map(({ connectionId, ...row }) => [
        connectionId,
        JSON.parse(cipher.open(row, connectionId).toString()) as Credential,
      ]),
    );
  }

  return {
    async put(connectionId, value) {
      const row = sealed(connectionId, value);
      await db
        .insert(credential)
        .values({ connectionId, ...row })
        .onConflictDoUpdate({
          target: credential.connectionId,
          set: { ...row, updatedAt: new Date() },
        });
    },

    async get(connectionId) {
      return (await getMany([connectionId])).get(connectionId) ?? null;
    },

    getMany,

    async delete(connectionId) {
      await db.delete(credential).where(eq(credential.connectionId, connectionId));
    },

    async lease(connectionId, owner, ms) {
      const [row] = await db
        .update(credential)
        // Taking the lease changes nothing people see about the credential.
        .set({ ...leases.take(owner, ms), updatedAt: sql`${credential.updatedAt}` })
        .where(and(eq(credential.connectionId, connectionId), leases.expired()))
        .returning({ epoch: credential.leaseEpoch });
      return row ? { owner, epoch: row.epoch } : null;
    },

    async putHeld(connectionId, lease, value) {
      const rows = await db
        .update(credential)
        .set({ ...sealed(connectionId, value), ...leases.release(), updatedAt: new Date() })
        .where(and(eq(credential.connectionId, connectionId), leases.held(lease)))
        .returning({ connectionId: credential.connectionId });
      return rows.length > 0;
    },

    async putIf(connectionId, holds, value) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ keyVersion: credential.keyVersion, data: credential.sealed })
          .from(credential)
          .where(eq(credential.connectionId, connectionId))
          .for("update");
        if (!row) return false;
        const stored = JSON.parse(cipher.open(row, connectionId).toString()) as Credential;
        if (!holds(stored)) return false;
        await tx
          .update(credential)
          .set({ ...sealed(connectionId, value), updatedAt: new Date() })
          .where(eq(credential.connectionId, connectionId));
        return true;
      });
    },

    async release(connectionId, lease) {
      await db
        .update(credential)
        .set({ ...leases.release(), updatedAt: sql`${credential.updatedAt}` })
        .where(and(eq(credential.connectionId, connectionId), leases.held(lease)));
    },
  };
}
