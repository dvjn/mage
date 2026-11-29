// The agent's tools, as other subsystems reach them: the registry and what it describes of each
// tool and call, what the agent can use in a thread, searching tools and MCP servers' tools, the
// tools' settings and signatures, and what orgs and spaces set their tools to.

export {
  createToolDecisions,
  createTools,
  definitionOf,
  lastWriter,
  offIn,
  toolsShown,
} from "./registry.ts";
export type {
  AnyToolSpec,
  CallPresentation,
  CallStates,
  CallView,
  DeferredTool,
  LiveReporter,
  ModelNames,
  People,
  ProducedFile,
  SpaceTools,
  ToolContext,
  ToolDecisions,
  ToolNames,
  ToolOutput,
  ToolPolicyFields,
  ToolPolicyRecord,
  ToolPolicyStore,
  ToolSettingStore,
  ToolSpec,
  Tools,
  Toolset,
  UseTest,
  Vouch,
} from "./registry.ts";
export type { Approval, Authority, Decision, Influence, Person, Rule, ToolRule } from "./ports.ts";
export { agentCapabilities, createCapabilities } from "./scope.ts";
export type { AgentCapabilities, AgentTools, CapabilitiesLoader, Scope } from "./scope.ts";
export { createMcpTools, createToolSearch, deferredByServer, foundIn, notOnYet } from "./search.ts";
export { createToolSettingStore } from "./setting-store.ts";
export {
  closest,
  functionNames,
  listedSignature,
  parametersOf,
  signatureOf,
  signaturesText,
  takesNull,
} from "./signatures.ts";
export type { ToolSchemas } from "./signatures.ts";
export { createThreadToolStore } from "./thread-tool-store.ts";
