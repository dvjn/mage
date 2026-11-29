// The plain wording of a failed run, composed from its kind and raw message: what the model, a parent
// agent and the thread list's status and pop-ups say. The transcript has its own wording.

import { parseModelRef } from "@/shared/model-ref.ts";
import { type FailureKind, STEP_LIMIT_SENTENCE } from "@/shared/threads/events.ts";

export const CONNECTION_LABELS = { codex: "Codex", claude: "Claude" } as const;

export type ConnectionKind = keyof typeof CONNECTION_LABELS;

export function connectionOf(ref: string): ConnectionKind | undefined {
  const { connectionId } = parseModelRef(ref);
  return Object.hasOwn(CONNECTION_LABELS, connectionId)
    ? (connectionId as ConnectionKind)
    : undefined;
}

// Each takes the connection's label, or none for a provider not named.
const KIND_MESSAGES: Record<
  "auth" | "limit" | "model" | "network" | "context",
  (label?: string) => string
> = {
  auth: (label = "provider") =>
    `The ${label} sign-in no longer works. Reconnect it in Model providers.`,
  limit: (label = "Provider") => `${label} limit reached.`,
  model: (label = "The provider") => `${label} cannot use this model. Pick another model.`,
  network: (label = "the provider") => `Couldn't reach ${label}.`,
  context: () => "The conversation is too long for this model. Compact the thread to continue.",
};

// The sentence for a failure: what the provider said when it said something, else one for its kind.
export function failureSentence(failure: {
  error?: string;
  kind?: FailureKind;
  connection?: ConnectionKind;
}): string {
  const { error, kind, connection } = failure;
  switch (kind) {
    case "no_model":
      return "Pick a model for this thread.";
    case "gone":
      return "The thread is gone.";
    case "interrupted":
      return "The server stopped while the agent was replying.";
    case "gave_up":
      return "The agent stopped too many times on this input and gave up.";
    case "step_limit":
      return STEP_LIMIT_SENTENCE;
    case "model_error":
      return `The model failed: ${error}`;
    case undefined:
      return error || "The agent could not reply.";
    default:
      return error || KIND_MESSAGES[kind](connection && CONNECTION_LABELS[connection]);
  }
}
