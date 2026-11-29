// Hosts and workspaces, as other subsystems reach them: the service and store, the adapter that
// logs in to a host and its errors, and where a thread's workspace sits on it.

export { HostError, HostKeyChanged } from "./adapter.ts";
export type {
  EnvironmentAdapter,
  ExecResult,
  HostTarget,
  ScriptResult,
  WorkspaceAt,
} from "./adapter.ts";
export { workspacePath } from "./command.ts";
export { createEnvironments } from "./service.ts";
export type { Environments } from "./service.ts";
export { createSshAdapter, generateKeypair } from "./ssh.ts";
export { clearHosts, createEnvironmentStore } from "./store.ts";
export type { EnvironmentStore } from "./store.ts";
