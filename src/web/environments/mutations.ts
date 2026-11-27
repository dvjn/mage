// Changes to hosts: adding one, which logs in there first, changing it, checking its connection,
// installing its key with a password, accepting its new host key, and removing it; and closing a
// thread's workspace on one.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  environmentHostSchema,
  type HostChanges,
  type NewEnvironmentHost,
} from "@/shared/environments.ts";
import { apiClient } from "@/web/api/api-client";
import { apiErrorOf, errorOf } from "@/web/api/api-errors";
import type { Scope } from "@/web/shell/scope";

function useHostsChanged() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["environment-hosts"] });
}

export function useAddHost(scope: Scope) {
  const changed = useHostsChanged();
  return useMutation({
    mutationFn: async (json: NewEnvironmentHost) => {
      const res =
        scope.kind === "org"
          ? await apiClient.v1.org["environment-hosts"].$post({ json })
          : await apiClient.v1.spaces[":id"]["environment-hosts"].$post({
              param: { id: scope.spaceId },
              json,
            });
      if (!res.ok) throw await apiErrorOf(res);
      return environmentHostSchema.parse(await res.json());
    },
    onSuccess: changed,
  });
}

export function useUpdateHost() {
  const changed = useHostsChanged();
  return useMutation({
    mutationFn: async ({ id, ...json }: HostChanges & { id: string }) => {
      const res = await apiClient.v1["environment-hosts"][":id"].$patch({ param: { id }, json });
      if (!res.ok) throw await apiErrorOf(res);
      return environmentHostSchema.parse(await res.json());
    },
    onSuccess: changed,
  });
}

export function useCheckHost() {
  const changed = useHostsChanged();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.v1["environment-hosts"][":id"].check.$post({ param: { id } });
      if (!res.ok) throw new Error(await errorOf(res));
      return environmentHostSchema.parse(await res.json());
    },
    onSuccess: changed,
  });
}

// Where a key is installed with a password: a saved host, or a draft's key on the machine about
// to be added.
export type KeyTarget =
  | { hostId: string }
  | { draftId: string; address: string; port: number; login: string };

// Installs the key, answering the saved host as checked after, or null for a draft. Callers reset
// it once it settles, and it is dropped at once, so the password it was given does not stay
// behind.
export function useInstallHostKey() {
  const changed = useHostsChanged();
  return useMutation({
    mutationFn: async ({ password, ...to }: KeyTarget & { password: string }) => {
      if ("draftId" in to) {
        const { draftId, ...where } = to;
        const res = await apiClient.v1["environment-host-drafts"][":id"]["install-key"].$post({
          param: { id: draftId },
          json: { password, ...where },
        });
        if (!res.ok) throw new Error(await errorOf(res));
        return null;
      }
      const res = await apiClient.v1["environment-hosts"][":id"]["install-key"].$post({
        param: { id: to.hostId },
        json: { password },
      });
      if (!res.ok) throw new Error(await errorOf(res));
      return environmentHostSchema.parse(await res.json());
    },
    onSuccess: (host) => (host ? changed() : undefined),
    gcTime: 0,
  });
}

// Accepts the host key a host presented, by the fingerprint the person compared, then checks the
// host with it. The hosts are read again either way, so one refused for a key that changed again
// shows the new one.
export function useAcceptHostKey() {
  const changed = useHostsChanged();
  return useMutation({
    mutationFn: async ({ id, fingerprint }: { id: string; fingerprint: string }) => {
      const res = await apiClient.v1["environment-hosts"][":id"]["accept-host-key"].$post({
        param: { id },
        json: { fingerprint },
      });
      if (!res.ok) throw new Error(await errorOf(res));
      return environmentHostSchema.parse(await res.json());
    },
    onSettled: changed,
  });
}

export function useCloseWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.v1["thread-workspaces"][":id"].close.$post({ param: { id } });
      if (!res.ok) throw new Error(await errorOf(res));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["thread-workspaces"] }),
  });
}

// Removes a host, deleting the folders of the workspaces on it first or keeping them there.
export function useRemoveHost() {
  const queryClient = useQueryClient();
  const changed = useHostsChanged();
  return useMutation({
    mutationFn: async ({ id, workspaces }: { id: string; workspaces: "clean" | "keep" }) => {
      const res = await apiClient.v1["environment-hosts"][":id"].$delete({
        param: { id },
        json: { workspaces },
      });
      if (!res.ok) throw await apiErrorOf(res);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["thread-workspaces"] });
      return changed();
    },
  });
}
