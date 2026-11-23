// How much of a space reaches a person: every new thread, only the threads they follow, or
// nothing; and whether they follow every thread started in it from now on.

import * as z from "zod";

export const LEVELS = ["all", "followed", "mute"] as const;

export const levelSchema = z.enum(LEVELS);

export type Level = z.infer<typeof levelSchema>;

export const spaceLevelSchema = z.object({ level: levelSchema, followNew: z.boolean() });

export type SpaceLevel = z.infer<typeof spaceLevelSchema>;

// What a person changes of it; what they leave out stays.
export const spaceLevelBodySchema = spaceLevelSchema.partial();
