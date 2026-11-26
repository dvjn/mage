// The Workspaces page of the org's settings or a space's: threads' open workspaces on the page's own
// hosts, for those who manage them to close.

import { useQuery } from "@tanstack/react-query";

import { EmptyState } from "@/web/components/page-states";
import { workspacesQuery } from "@/web/environments/queries";
import { WorkspaceRow } from "@/web/environments/workspace-row";
import type { Scope } from "@/web/shell/scope";
import { SettingsCard, SettingsTitle } from "@/web/shell/settings-page";

export function WorkspacesPage({ scope }: { scope: Scope }) {
  const workspaces = useQuery(workspacesQuery(scope));
  const items = workspaces.data?.items ?? [];
  return (
    <>
      <SettingsTitle
        title="Workspaces"
        description={
          scope.kind === "org"
            ? "Open workspaces on the organization's environments."
            : "Open workspaces on this space's environments."
        }
      />
      <SettingsCard state={workspaces}>
        {items.length === 0 ? (
          <EmptyState compact title="No open workspaces" />
        ) : (
          <ul className="-my-2 flex flex-col divide-y">
            {items.map((workspace) => (
              <WorkspaceRow
                key={workspace.id}
                workspace={workspace}
                canClose={workspaces.data?.canClose ?? false}
              />
            ))}
          </ul>
        )}
      </SettingsCard>
    </>
  );
}
