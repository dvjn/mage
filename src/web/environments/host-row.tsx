// One host in the Hosts card: its name, where Mage logs in, and how its last check went, with its
// error; for one the reader manages, a menu to check it again, install its key with a password,
// copy its public key, or remove it.

import { Building2Icon, CopyIcon, KeyRoundIcon, PlugIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import type { EnvironmentHost } from "@/shared/environments.ts";
import { ConfirmDialog } from "@/web/components/confirm-dialog";
import { useCopy } from "@/web/shell/toaster";
import { MoreMenu } from "@/web/components/more-menu";
import { DropdownMenuItem } from "@/web/components/ui/dropdown-menu";
import { WithTooltip } from "@/web/components/with-tooltip";
import { HostPasswordDialog } from "@/web/environments/host-password-dialog";
import { useCheckHost, useRemoveHost } from "@/web/environments/mutations";
import { RowBadge } from "@/web/shell/settings-row";

export function HostStatus({ host, checking }: { host: EnvironmentHost; checking?: boolean }) {
  if (checking) return <RowBadge tone="quiet">Checking…</RowBadge>;
  if (host.status === "ready") return <RowBadge tone="ok">Ready</RowBadge>;
  if (host.status === "failed") return <RowBadge tone="error">Failed</RowBadge>;
  return <RowBadge tone="quiet">Not checked</RowBadge>;
}

export function HostRow({
  host,
  org,
  canManage,
}: {
  host: EnvironmentHost;
  // One of the org's, on a space's page.
  org: boolean;
  canManage: boolean;
}) {
  const check = useCheckHost();
  const copy = useCopy();
  const removal = useRemoveHost();
  const [removing, setRemoving] = useState(false);
  const [installing, setInstalling] = useState(false);
  const error = check.error?.message ?? (host.status === "failed" ? host.error : null);
  return (
    <li aria-label={host.name} className="group flex min-h-8 items-start gap-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          {org && (
            <WithTooltip label="Organization">
              <Building2Icon
                aria-label="Organization"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </WithTooltip>
          )}
          <span className="truncate text-sm font-semibold">{host.name}</span>
          <HostStatus host={host} checking={check.isPending} />
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {host.description && `${host.description} · `}
          {host.login}@{host.address}
          {host.port !== 22 && `:${host.port}`}
        </p>
        {error && !check.isPending && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <MoreMenu
        row
        name={host.name}
        empty={org || !canManage}
        destructive={
          <DropdownMenuItem variant="destructive" onClick={() => setRemoving(true)}>
            <Trash2Icon />
            Remove
          </DropdownMenuItem>
        }
      >
        <DropdownMenuItem onClick={() => check.mutate(host.id)}>
          <PlugIcon />
          Check connection
        </DropdownMenuItem>
        {host.canInstallKey && (
          <DropdownMenuItem onClick={() => setInstalling(true)}>
            <KeyRoundIcon />
            Enter password
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => copy(host.publicKey, "Public key")}>
          <CopyIcon />
          Copy public key
        </DropdownMenuItem>
      </MoreMenu>
      <HostPasswordDialog host={host} open={installing} onOpenChange={setInstalling} />
      <ConfirmDialog
        open={removing}
        onOpenChange={(open) => {
          setRemoving(open);
          if (!open) removal.reset();
        }}
        title={`Remove ${host.name}?`}
        description="Threads lose their workspaces on it."
        error={removal.error?.message}
        disabled={removal.isPending}
        action="Remove"
        onConfirm={() => removal.mutate(host.id, { onSuccess: () => setRemoving(false) })}
      />
    </li>
  );
}
