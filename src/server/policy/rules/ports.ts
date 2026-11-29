// What the tools' routes ask of a thread's calls: deciding on one that waits, answering its
// questions, sending it to the background and cancelling it, for a reader who may post. The app
// passes the calls in.

import type { Reader } from "@/server/tenancy/scopes/index.ts";
import type { AskAnswers } from "@/shared/ask.ts";
import type { ToolScope } from "@/shared/threads/events.ts";

export interface CallActions {
  decide: (
    reader: Reader,
    callId: string,
    decision: { allow: boolean; scope: ToolScope },
  ) => Promise<unknown>;
  answer: (reader: Reader, callId: string, answers: AskAnswers | null) => Promise<unknown>;
  toJob: (reader: Reader, callId: string) => Promise<unknown>;
  cancel: (reader: Reader, callId: string) => Promise<unknown>;
}
