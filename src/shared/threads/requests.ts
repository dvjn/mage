// The bodies that make a thread, post and change its messages, and act on it.

import * as z from "zod";

import { MAX_FILES_PER_MESSAGE } from "@/shared/files.ts";
import { commandInputSchema } from "@/shared/threads/commands.ts";
import { deliverySchema, toolScopeSchema } from "@/shared/threads/events.ts";
import { effortSchema } from "@/shared/threads/thread.ts";

const messageTextSchema = z.string().trim().min(1).max(100_000);

// The files a message carries, by the ids they were uploaded as.
const messageFilesSchema = z.array(z.string().min(1)).max(MAX_FILES_PER_MESSAGE).optional();

// A message has text, files or both.
export const messageInputSchema = z
  .object({
    text: z.string().trim().max(100_000).default(""),
    mode: deliverySchema.default("steer"),
    // The command the text starts with, when it is sent as one.
    command: commandInputSchema.optional(),
    files: messageFilesSchema,
  })
  .refine((input) => input.text.length > 0 || (input.files?.length ?? 0) > 0);

// A change to a message still waiting: its text, or steering instead of queueing or back.
export const pendingChangeSchema = z
  .object({
    text: messageTextSchema.optional(),
    mode: z.enum(["steer", "queue"]).optional(),
  })
  .refine((change) => change.text !== undefined || change.mode !== undefined);

// A new thread: its first message, and the model and effort it starts with instead of its space's
// defaults.
export const newThreadSchema = z.object({
  text: messageTextSchema.optional(),
  model: z.string().min(1).optional(),
  effort: effortSchema.optional(),
  // The command the text starts with, when it is sent as one.
  command: commandInputSchema.optional(),
  files: messageFilesSchema,
});

export const threadUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  // Null follows the space's default model.
  model: z.string().min(1).nullable().optional(),
  // Null follows the space's default effort.
  effort: effortSchema.nullable().optional(),
});

// The space a thread moves to, at its top.
export const threadMoveSchema = z.object({ spaceId: z.string().min(1) });

// A person's decision on a tool call waiting for one.
export const toolDecisionSchema = z.object({
  allow: z.boolean(),
  scope: toolScopeSchema.default("once"),
});

// How far into the thread the reader has seen.
export const threadReadSchema = z.object({ seq: z.number().int().nonnegative() });

// Whether the reader follows the thread.
export const threadFollowSchema = z.object({ following: z.boolean() });

// The run whose reply to try again.
export const retrySchema = z.object({ runId: z.string().min(1) });
