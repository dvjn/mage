// Hosts: machines an org or a space adds for its agents to work on, each logged in to with a key
// Mage made for it.

import * as z from "zod";

export const environmentHostStatusSchema = z.enum(["pending", "ready", "failed"]);

export type EnvironmentHostStatus = z.infer<typeof environmentHostStatusSchema>;

export const environmentHostSchema = z.object({
  id: z.string(),
  // The space it was added for; null for the whole org.
  spaceId: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  address: z.string(),
  port: z.number(),
  login: z.string(),
  // What the host's login user authorizes.
  publicKey: z.string(),
  status: environmentHostStatusSchema,
  error: z.string().nullable(),
  checkedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  // Its key may be installed with the login user's password: it is not ready.
  canInstallKey: z.boolean(),
});

export type EnvironmentHost = z.infer<typeof environmentHostSchema>;

// The hosts a settings page shows: the org's, read only, on a space's page; the page's own; and
// whether the reader may add and change its own.
export const environmentHostListSchema = z.object({
  org: z.array(environmentHostSchema),
  own: z.array(environmentHostSchema),
  canManage: z.boolean(),
});

export type EnvironmentHostList = z.infer<typeof environmentHostListSchema>;

export const newEnvironmentHostSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/, "Use letters, digits, . _ and -, up to 63"),
  description: z.string().trim().max(200).default(""),
  address: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.:[\]_-]{1,253}$/, "Use a host name or an IP address"),
  port: z.number().int().min(1).max(65535).default(22),
  login: z
    .string()
    .trim()
    .regex(/^[a-z_][a-z0-9_.-]{0,31}$/, "Use a Unix user name"),
});

export type NewEnvironmentHost = z.infer<typeof newEnvironmentHostSchema>;

// The login user's password, used once to install the host's key; kept as typed.
export const hostPasswordSchema = z.object({ password: z.string().min(1).max(1024) });

// A thread's workspace on one of the page's hosts, with its thread when the reader may read it.
export const threadWorkspaceSchema = z.object({
  id: z.string(),
  host: z.object({ id: z.string(), name: z.string() }),
  thread: z.object({ id: z.string(), title: z.string().nullable() }).nullable(),
  // Closing: its user is deleted once the host answers.
  status: z.enum(["open", "closing"]),
  openedAt: z.iso.datetime().nullable(),
});

export type ThreadWorkspace = z.infer<typeof threadWorkspaceSchema>;

export const threadWorkspaceListSchema = z.object({
  items: z.array(threadWorkspaceSchema),
  canClose: z.boolean(),
});

export type ThreadWorkspaceList = z.infer<typeof threadWorkspaceListSchema>;
