// MCP servers, as other subsystems reach them: the servers orgs and spaces add, their stores, the
// client that reaches them, and the hint a server's prompts give.

export { createMcpClient, mcpOAuthClientAt } from "./client.ts";
export { promptHint } from "./prompts.ts";
export { createMcpServers } from "./service.ts";
export type { McpServers } from "./service.ts";
export { createMcpCredentialStore, createMcpServerStore } from "./store.ts";
