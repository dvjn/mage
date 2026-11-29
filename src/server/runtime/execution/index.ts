// The agent's runs, as other subsystems reach them: starting, stopping and ending them, the worker
// that drives them, their store, what the agent reads besides the thread, compacting it, how full
// its context is, and Mage's own Thread and Rich replies toolsets.

export { createAgentViews } from "./agent-view.ts";
export { anythingToCompact, summarise } from "./compaction.ts";
export { shownContext } from "./context-advisor.ts";
export { createExecution } from "./execution.ts";
export type { Execution, Run, RunReads } from "./execution.ts";
export { createRichReplies } from "./rich-replies.ts";
export { createRunStore } from "./store.ts";
export { createSystemTools } from "./system-tools.ts";
export type { RunWorkerOptions } from "./worker.ts";
