// Closing workspaces: their processes ended and their folder deleted on the host, then the row. A
// row is marked closing first and stays until its folder is gone, so a host that does not answer
// is tried again later, and a workspace whose thread was deleted, by whatever path, is found by the
// sweep and closed the same way. Every close goes through here: the agent's, a manager's and the
// sweep's. A close does not wait for a call running in the workspace: ending its processes ends it.

import { type EnvironmentAdapter, HostError } from "./adapter.ts";
import type { EnvironmentStore } from "./store.ts";

// How long a host that did not answer is left before it is tried again.
export const CLOSE_RETRY_MS = 10 * 60 * 1000;
// The most closed in one pass of the sweep.
const SWEEP_LIMIT = 20;

export type CloseResult = "closed" | { pending: string };

export type Closer = ReturnType<typeof createCloser>;

export function createCloser(options: {
  store: EnvironmentStore;
  adapter: Pick<EnvironmentAdapter, "destroyWorkspace">;
  now: () => Date;
}) {
  const { store, adapter, now } = options;

  return {
    // Marks the workspace closing and deletes it on the host; a host that does not answer leaves
    // it closing for the sweep.
    async close(workspace: {
      id: string;
      hostId: string;
      path: string | null;
    }): Promise<CloseResult> {
      await store.closing(workspace.id);
      const target = await store.targetOf(workspace.hostId);
      try {
        // A host removed meanwhile took the row with it.
        if (target) {
          await adapter.destroyWorkspace(target, { id: workspace.id, path: workspace.path });
        }
      } catch (err) {
        if (!(err instanceof HostError)) throw err;
        await store.closeTried([workspace.id], now());
        return { pending: err.message };
      }
      await store.closed([workspace.id]);
      return "closed";
    },

    // Closes the workspaces whose threads are gone and those left closing, a host that did not
    // answer lately left for later; answers how many it closed.
    async sweep(): Promise<number> {
      await store.orphaned();
      const due = await store.closable(new Date(now().getTime() - CLOSE_RETRY_MS), SWEEP_LIMIT);
      const closed: string[] = [];
      const tried: string[] = [];
      for (const { id, path, target } of due) {
        try {
          await adapter.destroyWorkspace(target, { id, path });
          closed.push(id);
        } catch (err) {
          if (!(err instanceof HostError)) throw err;
          tried.push(id);
        }
      }
      await store.closed(closed);
      await store.closeTried(tried, now());
      return closed.length;
    },
  };
}
