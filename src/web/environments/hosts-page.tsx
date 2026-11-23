// The Hosts page of the org's settings or a space's: the machines the agent opens workspaces on.
// A space's lists the org's first, which only the org's owners change.

import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import type { EnvironmentHost } from "@/shared/environments.ts";
import { EmptyState } from "@/web/components/page-states";
import { HostDialog } from "@/web/environments/host-dialog";
import { HostRow } from "@/web/environments/host-row";
import { hostsQuery } from "@/web/environments/queries";
import { HeaderAction } from "@/web/shell/people-table";
import type { Scope } from "@/web/shell/scope";
import { SettingsCard, SettingsTitle } from "@/web/shell/settings-page";

export function HostsPage({ scope }: { scope: Scope }) {
  const hosts = useQuery(hostsQuery(scope));
  // The host dialog, opened to add one or on a host; the host stays while it closes.
  const [dialog, setDialog] = useState<{ open: boolean; host?: EnvironmentHost }>({
    open: false,
  });
  const openOn = (host: EnvironmentHost) => setDialog({ open: true, host });
  const org = hosts.data?.org ?? [];
  const own = hosts.data?.own ?? [];
  const canManage = hosts.data?.canManage ?? false;
  return (
    <>
      <SettingsTitle
        title="Hosts"
        description={
          scope.kind === "org"
            ? "Machines the agent works on in every space."
            : "Machines the agent works on in this space."
        }
        action={
          canManage && (
            <HeaderAction
              icon={<PlusIcon />}
              label="Add host"
              onClick={() => setDialog({ open: true })}
            />
          )
        }
      />
      <SettingsCard state={hosts}>
        {org.length + own.length === 0 ? (
          <EmptyState compact title="No hosts" />
        ) : (
          <ul className="-my-2 flex flex-col divide-y">
            {org.map((host) => (
              <HostRow key={host.id} host={host} org canManage={false} onOpen={openOn} />
            ))}
            {own.map((host) => (
              <HostRow
                key={host.id}
                host={host}
                org={false}
                canManage={canManage}
                onOpen={openOn}
              />
            ))}
          </ul>
        )}
      </SettingsCard>
      <HostDialog
        scope={scope}
        {...(dialog.host && { host: dialog.host })}
        open={dialog.open}
        onOpenChange={(open) => setDialog((was) => ({ ...was, open }))}
      />
    </>
  );
}
