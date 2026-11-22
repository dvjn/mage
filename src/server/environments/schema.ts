// Machines an org or a space added for agents to work on.

import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

import { at, bytes, NOW } from "@/server/db/columns.ts";
import { organization, user } from "@/server/orgs/schema.ts";
import { space } from "@/server/spaces/schema.ts";

// A host an org's owners added for all its spaces, or a space's managers for that space alone,
// with the keypair Mage made for it and the host key it pinned on first contact.
export const environmentHost = pgTable(
  "environment_host",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // The space it was added for; null for the whole org.
    spaceId: text("space_id").references(() => space.id, { onDelete: "cascade" }),
    // What the agent calls it, unique in the org whatever its case.
    name: text("name").notNull(),
    description: text("description").default("").notNull(),
    address: text("address").notNull(),
    port: integer("port").notNull(),
    // The user Mage logs in as, who makes workspace users with sudo.
    login: text("login").notNull(),
    publicKey: text("public_key").notNull(),
    // The private key, sealed by the cipher.
    keyVersion: integer("key_version").notNull(),
    sealedKey: bytes("sealed_key").notNull(),
    // `<type> <base64>`, pinned on the first connection; null until then.
    hostKey: text("host_key"),
    // Not yet checked, logged in with sudo when last checked, or failed, and why.
    status: text("status", { enum: ["pending", "ready", "failed"] }).notNull(),
    error: text("error"),
    checkedAt: at("checked_at"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: at("created_at").default(NOW).notNull(),
    updatedAt: at("updated_at")
      .default(NOW)
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("environment_host_name_idx").on(table.organizationId, sql`lower(${table.name})`),
    index("environment_host_space_idx").on(table.spaceId),
  ],
);
