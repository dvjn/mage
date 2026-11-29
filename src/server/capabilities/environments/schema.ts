// Machines an org or a space added for agents to work on, and each thread's place on one: a folder
// of its own under the host's workspace folder.

import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

import { at, bytes, NOW } from "@/server/platform/db/columns.ts";
import { organization, user } from "@/server/tenancy/orgs/schema.ts";
import { space } from "@/server/tenancy/spaces/schema.ts";
import { DEFAULT_WORKSPACE_FOLDER } from "@/shared/environments.ts";
import { machine } from "@/server/platform/sync/machine.ts";
import { thread } from "@/server/journal/thread/schema.ts";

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
    // The user Mage logs in as, whom every workspace on the host runs as.
    login: text("login").notNull(),
    // Where its workspaces' folders are made: an absolute path, or one under the login user's
    // home as `~/...`. Workspaces already open keep the path they were opened at.
    workspaceFolder: text("workspace_folder").default(DEFAULT_WORKSPACE_FOLDER).notNull(),
    publicKey: text("public_key").notNull(),
    // The private key, sealed by the cipher.
    keyVersion: integer("key_version").notNull(),
    sealedKey: bytes("sealed_key").notNull(),
    // `<type> <base64>`, pinned on the first connection; null until then.
    hostKey: text("host_key"),
    // The host key it answered with in place of the pinned one when it last failed on that, which
    // may be accepted to pin it instead; null otherwise.
    presentedHostKey: text("presented_host_key"),
    // Not yet checked, logged in and ran a command when last checked, or failed, and why.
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

// A host being added: the keypair Mage made for it, held for the person adding it until the host
// is added with it, or it expires.
export const environmentHostDraft = pgTable(
  "environment_host_draft",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // The space it is for; null for the whole org.
    spaceId: text("space_id").references(() => space.id, { onDelete: "cascade" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    publicKey: text("public_key").notNull(),
    keyVersion: integer("key_version").notNull(),
    sealedKey: bytes("sealed_key").notNull(),
    // The host key the machine at this address and port presented when the key was installed
    // there with a password, which adding it there then requires; null until then.
    hostKey: text("host_key"),
    hostKeyAddress: text("host_key_address"),
    hostKeyPort: integer("host_key_port"),
    expiresAt: at("expires_at").notNull(),
  },
  (table) => [index("environment_host_draft_expires_idx").on(table.expiresAt)],
);

export const WORKSPACE_STATES = ["opening", "open", "closing"] as const;

export type WorkspaceStatus = (typeof WORKSPACE_STATES)[number];

export const workspaceMachine = machine({
  states: WORKSPACE_STATES,
  transitions: {
    // Its folder exists on the host.
    open: { from: ["opening"], to: "open" },
    // Its processes are to be ended and its folder deleted; the row goes once they are.
    close: { from: ["opening", "open"], to: "closing" },
  },
});

// A thread's place on a host: a private folder of its own under the host's workspace folder, where
// its commands start. A row left opening is finished by the next open. A deleted thread leaves its
// row behind, threadless, for the sweep to close: the row stays until its folder is gone from the
// host.
export const threadWorkspace = pgTable(
  "thread_workspace",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").references(() => thread.id, { onDelete: "set null" }),
    // A host is deleted only once its workspaces are, so one opened as it is removed is seen.
    hostId: text("host_id")
      .notNull()
      .references(() => environmentHost.id, { onDelete: "restrict" }),
    // Its folder: the host's workspace folder and its id, `~/...` as it may be, from when it is
    // opening; then the absolute path the host made. Null only for a row made before it was kept.
    path: text("path"),
    status: text("status", { enum: WORKSPACE_STATES }).notNull(),
    createdAt: at("created_at").default(NOW).notNull(),
    openedAt: at("opened_at"),
    // When closing it last found the host not answering.
    closeTriedAt: at("close_tried_at"),
  },
  (table) => [
    uniqueIndex("thread_workspace_thread_host_idx").on(table.threadId, table.hostId),
    index("thread_workspace_host_idx").on(table.hostId),
    workspaceMachine.check("thread_workspace_status_check", table.status),
  ],
);
