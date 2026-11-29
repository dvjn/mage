// What hosts tell the threads whose workspaces they change: a notice each, posted as the person who
// made the change. The app plugs in the queue.

import type { Notice } from "@/server/journal/notices/index.ts";

export interface NoticePoster {
  enqueue: (
    threadId: string,
    input: { kind: "notice"; notice: Notice },
    opts: { origin: { kind: "person"; id: string } },
  ) => Promise<unknown>;
}
