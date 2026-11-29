// Files people attach to what they post, and the threads that hold each. A file no thread holds is
// either just uploaded or left by threads that are gone, and is swept once old enough; a file a
// thread holds cannot be deleted, so a thread that comes to hold one as it is swept keeps it. Its
// bytes are kept in object storage under a key made from its id.

import { index, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

import { at, NOW } from "@/server/platform/db/columns.ts";
import { user } from "@/server/tenancy/orgs/schema.ts";
import { thread } from "@/server/journal/thread/schema.ts";

export const file = pgTable("file", {
  id: text("id").primaryKey(),
  uploadedBy: text("uploaded_by").references(() => user.id, { onDelete: "set null" }),
  // Read from the bytes.
  mediaType: text("media_type").notNull(),
  // As the browser named it.
  name: text("name"),
  size: integer("size").notNull(),
  createdAt: at("created_at").default(NOW).notNull(),
});

// A thread holding a file: the one it was posted in, and every copy of that thread.
export const threadFile = pgTable(
  "thread_file",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    fileId: text("file_id")
      .notNull()
      .references(() => file.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.fileId] }),
    index("thread_file_file_idx").on(table.fileId),
  ],
);
