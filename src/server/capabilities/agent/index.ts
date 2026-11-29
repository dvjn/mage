// What the agent is given to reply from, as other subsystems reach it: the thread's context for the
// model, its system prompt and guidance, and the messages notices and subagents are told in.

export {
  NO_GUIDANCE,
  contextOf,
  framingMessage,
  humanMessage,
  instructionsFor,
  movedOutput,
  noticeLine,
  noticesMessage,
} from "./context.ts";
export type { Guidance, ToolOn, ToolsetGuidance } from "./context.ts";
