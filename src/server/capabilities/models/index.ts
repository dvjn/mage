// Models, as other subsystems reach them: an org's connections and the models their lists have,
// the defaults threads reply from, the gateway a reply streams through, and the hosts behind it.

export { withFiles } from "./attachments.ts";
export type { Catalog, CatalogModel } from "./catalog.ts";
export { createModelChoiceStore } from "./choice-store.ts";
export { createConnectionStore } from "./connection-store.ts";
export { createConnections } from "./connections.ts";
export type { Connections } from "./connections.ts";
export { createCredentialStore } from "./credential-store.ts";
export { ModelError, modelPart } from "./gateway.ts";
export type {
  Effort,
  ModelEvent,
  ModelGateway,
  ModelMessage,
  ModelRequest,
  ModelTool,
  ModelToolCall,
  ModelUsage,
  ThreadRequest,
} from "./gateway.ts";
export { createHostAdapters } from "./hosts.ts";
export { createClaudeOAuth } from "./hosts/anthropic-claude.ts";
export {
  ECHO_WINDOW,
  FAKE_MODEL_REF,
  createFakeCatalogs,
  createFakeGateway,
} from "./hosts/fake-gateway.ts";
export { createCodexOAuth } from "./hosts/openai-codex.ts";
export { createModels, defaultsOf, replyFrom, replyTakesImages } from "./service.ts";
export type { Models, OpenModel, OrgModels } from "./service.ts";
