import { queryOptions } from "@tanstack/react-query";

import { environmentHostListSchema, threadWorkspaceListSchema } from "@/shared/environments.ts";
import { apiClient } from "@/web/api/api-client";
import type { Scope } from "@/web/shell/scope";

// The hosts a settings page lists: the org's, or a space's beside the org's.
export function hostsQuery(scope: Scope) {
  return queryOptions({
    queryKey: ["environment-hosts", scope.kind === "org" ? "org" : scope.spaceId],
    queryFn: async () => {
      const res =
        scope.kind === "org"
          ? await apiClient.v1.org["environment-hosts"].$get()
          : await apiClient.v1.spaces[":id"]["environment-hosts"].$get({
              param: { id: scope.spaceId },
            });
      if (!res.ok) throw new Error("could not read the hosts");
      return environmentHostListSchema.parse(await res.json());
    },
  });
}

// The open workspaces on the org's own hosts, or a space's own.
export function workspacesQuery(scope: Scope) {
  return queryOptions({
    queryKey: ["thread-workspaces", scope.kind === "org" ? "org" : scope.spaceId],
    queryFn: async () => {
      const res =
        scope.kind === "org"
          ? await apiClient.v1.org["thread-workspaces"].$get()
          : await apiClient.v1.spaces[":id"]["thread-workspaces"].$get({
              param: { id: scope.spaceId },
            });
      if (!res.ok) throw new Error("could not read the workspaces");
      return threadWorkspaceListSchema.parse(await res.json());
    },
  });
}
