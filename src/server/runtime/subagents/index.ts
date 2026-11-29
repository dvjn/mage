// Subagents, as other subsystems reach them: starting and keeping them, their store, the parent a
// subagent's thread goes by and the watches set on them.

export { parentOf } from "./parent.ts";
export { createSubagentStore } from "./store.ts";
export { createSubagents } from "./subagents.ts";
export type { Subagents } from "./subagents.ts";
export { createWatchStore } from "./watches.ts";
