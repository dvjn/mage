// What a person's feed stream says.

import * as z from "zod";

import { threadListItemSchema } from "@/shared/threads/list.ts";

export const popupSchema = z.object({ tag: z.string(), line: z.string() });

export type Popup = z.infer<typeof popupSchema>;

// What a person's feed stream says: a thread they can read changed, as it now reads for them,
// whether they are its guest, and, when the change newly reaches them, what a pop-up says of it (a
// tag shared by every tab that tells it, and its line); they saw a thread up to a seq, here or on
// another device; or a thread is gone for them, deleted or no longer theirs to read.
export const listChangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("thread"),
    thread: threadListItemSchema,
    shared: z.boolean(),
    popup: popupSchema.optional(),
  }),
  z.object({ kind: z.literal("read"), threadId: z.string(), seq: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("gone"), threadId: z.string() }),
]);

export type ListChange = z.infer<typeof listChangeSchema>;
