// Stand-ins for hosts in tests: an adapter that answers as machines would, keypairs, and a new
// host's fields.

import {
  type EnvironmentAdapter,
  type ExecResult,
  HostError,
  HostKeyChanged,
  type HostTarget,
  type ScriptResult,
  type WorkspaceAt,
} from "@/server/capabilities/environments/index.ts";

export const HOST_KEY = "ssh-ed25519 AAAAhost";

// Where the stand-in makes a workspace's folder in the default workspace folder.
export const folderOf = (login: string, id: string) =>
  `/home/${login}/agent-workspaces/${id.toLowerCase()}`;

// A workspace's folder as kept, made absolute as the stand-in's host would: `~/` is the login
// user's home.
const resolved = (login: string, path: string) => path.replace(/^~\//, `/home/${login}/`);

// A stand-in for the machines: one pinned at another host key refuses everything, a workspace
// folder under /root is not the login user's to write, port 1 answers nothing, Mage's key is refused
// until installed with `password` while `keyInstalled` is unset, workspace folders are made once
// `ensuresWait` lets them and not while `failWorkspaces` is set, nor deleted while `down` is set or, for the workspaces in
// `downFor`, ever; every command echoes the folder
// it ran in once `commandsWait` lets it, and the server's scripts are answered by `onScript`, or
// end well having printed nothing.
export function fakeHosts() {
  const state = {
    hostKey: HOST_KEY,
    keyInstalled: true,
    password: "right-password",
    installs: [] as { login: string; publicKey: string }[],
    // The workspaces' folders that are there.
    workspaces: new Set<string>(),
    made: 0,
    // Folders asked to be made, and what they wait on before they are.
    ensuring: 0,
    ensuresWait: null as Promise<void> | null,
    failWorkspaces: false,
    down: false,
    downFor: new Set<string>(),
    destroyed: 0,
    // Deletes asked for, and what they wait on before they answer.
    deleting: 0,
    deletesWait: null as Promise<void> | null,
    ran: [] as { path: string; command: string }[],
    // What commands wait on before they answer.
    commandsWait: null as Promise<void> | null,
    scripts: [] as { path: string; args: readonly string[]; stdin?: string }[],
    onScript: null as
      | ((
          workspace: WorkspaceAt,
          script: string,
          args: readonly string[],
          stdin: Buffer | undefined,
        ) => Partial<ScriptResult>)
      | null,
  };
  // Connecting as the SSH adapter does: refused at a host key other than the pinned one.
  const connect = (target: HostTarget) =>
    target.hostKey && target.hostKey !== state.hostKey
      ? Promise.reject(new HostKeyChanged(state.hostKey))
      : Promise.resolve();
  const adapter: EnvironmentAdapter = {
    check(target) {
      if (target.port === 1) {
        return Promise.resolve({
          ok: false,
          error: "The host is unreachable",
          failure: "unreachable",
        });
      }
      if (target.hostKey && target.hostKey !== state.hostKey) {
        return Promise.resolve({
          ok: false,
          error: "The host key changed",
          presentedKey: state.hostKey,
        });
      }
      if (!state.keyInstalled) {
        return Promise.resolve({
          ok: false,
          error: "The host refused the key",
          failure: "refused",
        });
      }
      if (target.workspaceFolder.startsWith("/root")) {
        return Promise.resolve({
          ok: false,
          error: `${target.login} cannot create or write ${target.workspaceFolder}`,
          hostKey: state.hostKey,
          failure: "folder",
        });
      }
      return Promise.resolve({ ok: true, hostKey: state.hostKey });
    },
    installKey(target, publicKey, password) {
      if (target.port === 1)
        return Promise.resolve({ ok: false, error: "The host is unreachable" });
      if (target.hostKey && target.hostKey !== state.hostKey) {
        return Promise.resolve({ ok: false, error: "The host key changed" });
      }
      if (password !== state.password) {
        return Promise.resolve({ ok: false, error: "The host refused the password" });
      }
      state.installs.push({ login: target.login, publicKey });
      state.keyInstalled = true;
      return Promise.resolve({ ok: true, hostKey: state.hostKey });
    },
    async ensureWorkspace(target, workspace) {
      await connect(target);
      state.ensuring += 1;
      await state.ensuresWait;
      if (state.failWorkspaces) {
        throw new HostError("The workspace could not be made");
      }
      const path = resolved(target.login, workspace.path);
      if (!state.workspaces.has(path)) state.made += 1;
      state.workspaces.add(path);
      return { path };
    },
    async destroyWorkspace(target, workspace) {
      await connect(target);
      state.deleting += 1;
      await state.deletesWait;
      if (state.down || state.downFor.has(workspace.id)) {
        throw new HostError("The host did not answer");
      }
      if (workspace.path && state.workspaces.delete(resolved(target.login, workspace.path))) {
        state.destroyed += 1;
      }
    },
    async exec(target, workspace, command, opts): Promise<ExecResult> {
      await connect(target);
      state.ran.push({ path: workspace.path, command });
      await state.commandsWait;
      opts.onOutput?.(`${workspace.path}\n`);
      return { exitCode: 3, output: `${workspace.path}\n`, cut: false, timedOut: false };
    },
    async script(target, workspace, script, opts) {
      await connect(target);
      const args = opts.args ?? [];
      state.scripts.push({
        path: workspace.path,
        args,
        ...(opts.stdin && { stdin: opts.stdin.toString() }),
      });
      return {
        exitCode: 0,
        stdout: Buffer.alloc(0),
        stderr: "",
        over: false,
        timedOut: false,
        ...state.onScript?.(workspace, script, args, opts.stdin),
      };
    },
  };
  return { adapter, state };
}

// Keypairs that say which they are.
let keys = 0;
export const keypairs = () => {
  keys += 1;
  return { privateKey: `private-key-${keys}`, publicKey: `ssh-ed25519 public-${keys}` };
};

// A new host's fields.
export const host = (name: string, login = "admin", port = 22) => ({
  name,
  description: `${name} box`,
  address: "box.internal",
  port,
  login,
});

type Api = (method: string, path: string, cookie: string, body?: object) => Promise<Response>;

// Adds a host as the dialog does: takes a key where hosts are added, then adds the host with it.
// The answer is the first refusal, or the added host.
export async function addHost(
  api: Api,
  cookie: string,
  fields: ReturnType<typeof host> & { workspaceFolder?: string },
  path = "/org/environment-hosts",
) {
  const started = await api(
    "POST",
    path.replace(/environment-hosts$/, "environment-host-drafts"),
    cookie,
  );
  if (!started.ok) return started;
  const { id } = (await started.json()) as { id: string };
  return api("POST", path, cookie, { ...fields, draftId: id });
}

// A host of the person's org, or of a space when given, that was never checked: one added
// before access had to work first.
export async function seedHost(
  app: { request(path: string, init: RequestInit): Response | Promise<Response> },
  email: string,
  fields: ReturnType<typeof host>,
  spaceId?: string,
): Promise<{ id: string }> {
  const res = await app.request("/api/test/seed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ host: { email, ...fields, ...(spaceId && { spaceId }) } }),
  });
  if (!res.ok) throw new Error(`seeding a host answered ${res.status}`);
  return (await res.json()) as { id: string };
}
