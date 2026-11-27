// Hosts: machines an org or a space adds for its agents to work on, each logged in to with a key
// Mage made for it.

import * as z from "zod";

// Where a host's workspaces are made when none is given.
export const DEFAULT_WORKSPACE_FOLDER = "~/agent-workspaces";

export const environmentHostStatusSchema = z.enum(["pending", "ready", "failed"]);

export type EnvironmentHostStatus = z.infer<typeof environmentHostStatusSchema>;

// A host key as a person compares it: its type, as ED25519, and its SHA256 fingerprint.
export const hostKeyPrintSchema = z.object({ type: z.string(), fingerprint: z.string() });

export type HostKeyPrint = z.infer<typeof hostKeyPrintSchema>;

export const environmentHostSchema = z.object({
  id: z.string(),
  // The space it was added for; null for the whole org.
  spaceId: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  address: z.string(),
  port: z.number(),
  login: z.string(),
  workspaceFolder: z.string(),
  // What the host's login user authorizes.
  publicKey: z.string(),
  status: environmentHostStatusSchema,
  error: z.string().nullable(),
  checkedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  // Its key may be installed with the login user's password: it is not ready.
  canInstallKey: z.boolean(),
  // It failed on a host key other than the pinned one, which may be accepted in its place.
  canAcceptHostKey: z.boolean(),
  // The pinned key and the one presented in its place, while that may be accepted.
  hostKeyChange: z
    .object({ old: hostKeyPrintSchema.nullable(), new: hostKeyPrintSchema })
    .nullable(),
  // How many threads have workspaces on it.
  workspaces: z.number(),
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

// The longest description of what a host is for, which the agent reads to choose one.
export const HOST_DESCRIPTION_MAX = 2000;

// What a host is given, by the rules the server holds it to.
export const hostFieldsSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/, "Use letters, digits, . _ and -, up to 63"),
  description: z
    .string()
    .trim()
    .max(HOST_DESCRIPTION_MAX, `Up to ${HOST_DESCRIPTION_MAX.toLocaleString("en")} characters`)
    .default(""),
  address: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.:[\]_-]{1,253}$/, "Use a host name or an IP address"),
  port: z.number().int().min(1, "1 to 65535").max(65535, "1 to 65535").default(22),
  login: z
    .string()
    .trim()
    .regex(/^[a-z_][a-z0-9_.-]{0,31}$/, "Use a Unix user name"),
  // An absolute path or one under the login user's home, of plain characters only, as it reaches
  // shell scripts on the host; without a trailing slash.
  workspaceFolder: z
    .string()
    .trim()
    .max(255, "Up to 255 characters")
    .regex(/^(\/|~\/)/, "Start with / or ~/")
    .refine(
      (path) => /^[A-Za-z0-9._@+/-]*$/.test(path.replace(/^~\//, "")),
      "Use letters, digits and . _ - @ + /",
    )
    .refine((path) => !/(^|\/)\.\.(\/|$)/.test(path), "No .. in the path")
    .transform((path) => path.replace(/\/+$/, ""))
    .refine((path) => path !== "" && path !== "~", "Name a folder, not / or ~/")
    .default(DEFAULT_WORKSPACE_FOLDER),
});

export type HostFields = z.infer<typeof hostFieldsSchema>;

// A host being added: the keypair Mage made for it, held for the person adding it, of which the
// public key is shown to be authorized on the machine before the host is added, and whether that
// may be done with the login user's password.
export const hostDraftSchema = z.object({
  id: z.string(),
  publicKey: z.string(),
  canInstallKey: z.boolean(),
});

export type HostDraft = z.infer<typeof hostDraftSchema>;

// Adding a host with its draft's keypair: added only once Mage logs in there with it.
export const newEnvironmentHostSchema = hostFieldsSchema.extend({ draftId: z.string().min(1) });

export type NewEnvironmentHost = z.infer<typeof newEnvironmentHostSchema>;

// What may change on a host once added, each only when given: its name and description, and where
// new workspaces are made. Without the defaults, so a field left out stays as it is.
const { name, description, workspaceFolder } = hostFieldsSchema.shape;
export const hostChangesSchema = z
  .object({ name, description: description.unwrap(), workspaceFolder: workspaceFolder.unwrap() })
  .partial();

export type HostChanges = z.infer<typeof hostChangesSchema>;

// What removing a host does with the workspaces on it: delete their folders on the machine first,
// or leave them there. Either way Mage closes them.
export const hostRemovalSchema = z.object({
  workspaces: z.enum(["clean", "keep"]).default("clean"),
});

export type HostRemoval = z.input<typeof hostRemovalSchema>;

// The login user's password, used once to install the host's key; kept as typed.
export const hostPasswordSchema = z.object({ password: z.string().min(1).max(1024) });

// Accepting a host's new host key: the fingerprint the person confirmed, which must still be the
// one the host presented.
export const hostKeyAcceptSchema = z.object({ fingerprint: z.string().min(1).max(200) });

// The password with who signs in where, to install a draft's key on a machine not yet added.
export const draftPasswordSchema = hostPasswordSchema.extend(
  hostFieldsSchema.pick({ address: true, port: true, login: true }).shape,
);

export type DraftPassword = z.input<typeof draftPasswordSchema>;

// One shell line that authorizes a public key for the user who runs it: ~/.ssh and its
// authorized_keys made private when missing, and the key added once. Run by sh, whatever shell it
// is pasted into.
export function authorizeCommand(publicKey: string) {
  const key = `'${publicKey.replaceAll("'", `'\\''`)}'`;
  const file = "~/.ssh/authorized_keys";
  const script = `umask 077 && mkdir -p ~/.ssh && touch ${file} && { grep -qxF -- "$0" ${file} || printf "%s\\n" "$0" >> ${file}; }`;
  return `sh -c '${script}' ${key}`;
}

// A thread's workspace on one of the page's hosts, with its thread when the reader may read it.
export const threadWorkspaceSchema = z.object({
  id: z.string(),
  host: z.object({ id: z.string(), name: z.string() }),
  thread: z.object({ id: z.string(), title: z.string().nullable() }).nullable(),
  // Closing: its folder is deleted once the host answers.
  status: z.enum(["open", "closing"]),
  openedAt: z.iso.datetime().nullable(),
});

export type ThreadWorkspace = z.infer<typeof threadWorkspaceSchema>;

export const threadWorkspaceListSchema = z.object({
  items: z.array(threadWorkspaceSchema),
  canClose: z.boolean(),
});

export type ThreadWorkspaceList = z.infer<typeof threadWorkspaceListSchema>;
