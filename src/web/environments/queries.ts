import { queryOptions } from "@tanstack/react-query";

import { environmentHostListSchema } from "@/shared/environments.ts";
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
