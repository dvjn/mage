// Changes to hosts: starting to add one and checking or installing its key before it is added,
// adding it, checking its connection, installing its key with a password, and removing it; and
// closing a thread's workspace on one.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  draftAccessSchema,
  environmentHostSchema,
  type HostDraftInput,
  hostDraftSchema,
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

// Starts adding a host: reaches it for its host key and has Mage make its keypair.
export function useStartHostDraft(scope: Scope) {
  return useMutation({
    mutationFn: async (json: HostDraftInput) => {
      const res =
        scope.kind === "org"
          ? await apiClient.v1.org["environment-host-drafts"].$post({ json })
          : await apiClient.v1.spaces[":id"]["environment-host-drafts"].$post({
              param: { id: scope.spaceId },
              json,
            });
      if (!res.ok) throw await apiErrorOf(res);
      return hostDraftSchema.parse(await res.json());
    },
  });
}

// Checks that Mage's key signs in to a host being added.
export function useCheckHostDraft() {
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.v1["environment-host-drafts"][":id"].check.$post({
        param: { id },
      });
      if (!res.ok) throw await apiErrorOf(res);
      return draftAccessSchema.parse(await res.json());
    },
  });
}

// Installs the key of a host being added with the password, then checks it. Callers reset it
// once it settles, and it is dropped at once, so the password does not stay behind.
export function useInstallDraftKey() {
  return useMutation({
    mutationFn: async ({ id, password }: { id: string; password: string }) => {
      const res = await apiClient.v1["environment-host-drafts"][":id"]["install-key"].$post({
        param: { id },
        json: { password },
      });
      if (!res.ok) throw await apiErrorOf(res);
      return draftAccessSchema.parse(await res.json());
    },
    gcTime: 0,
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

// Callers reset it once it settles, and it is dropped at once, so the password it was given does
// not stay behind.
export function useInstallHostKey() {
  const changed = useHostsChanged();
  return useMutation({
    mutationFn: async ({ id, password }: { id: string; password: string }) => {
      const res = await apiClient.v1["environment-hosts"][":id"]["install-key"].$post({
        param: { id },
        json: { password },
      });
      if (!res.ok) throw new Error(await errorOf(res));
      return environmentHostSchema.parse(await res.json());
    },
    onSuccess: changed,
    gcTime: 0,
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

export function useRemoveHost() {
  const changed = useHostsChanged();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.v1["environment-hosts"][":id"].$delete({ param: { id } });
      if (!res.ok) throw new Error(await errorOf(res));
    },
    onSuccess: changed,
  });
}
