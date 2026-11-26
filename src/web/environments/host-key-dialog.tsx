// Accepting the host key a host presented in place of its pinned one, after comparing the two
// fingerprints. Accepting pins it and checks the host, which says in a toast whether it is ready.

import type { EnvironmentHost, HostKeyPrint } from "@/shared/environments.ts";
import { ConfirmDialog } from "@/web/components/confirm-dialog";
import { useAcceptHostKey } from "@/web/environments/mutations";
import { useToast } from "@/web/shell/toaster";

export function HostKeyDialog({
  host,
  open,
  onOpenChange,
}: {
  host: EnvironmentHost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const toast = useToast();
  const accept = useAcceptHostKey();
  const change = host.hostKeyChange;

  function confirm() {
    if (!change) return;
    accept.mutate(
      { id: host.id, fingerprint: change.new.fingerprint },
      {
        onSuccess: (checked) => {
          if (checked.status === "ready") toast(`${checked.name} is ready`, "info");
          else toast("Host key accepted, access failed");
          onOpenChange(false);
          accept.reset();
        },
      },
    );
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) accept.reset();
      }}
      title="Accept new host key?"
      description={`${host.name} sent a different key. Accept only if the machine was rebuilt.`}
      error={accept.error?.message}
      {...(accept.isPending ? { pending: "Accepting…" } : {})}
      disabled={!change}
      action="Accept"
      onConfirm={confirm}
    >
      {change && (
        <dl className="flex flex-col rounded-lg border">
          {change.old && <KeyPrint label="Old key" print={change.old} />}
          <KeyPrint label="New key" print={change.new} />
        </dl>
      )}
    </ConfirmDialog>
  );
}

function KeyPrint({ label, print }: { label: string; print: HostKeyPrint }) {
  return (
    <div className="flex flex-col gap-0.5 px-3 py-2.5 not-first:border-t">
      <dt className="text-xs text-muted-foreground">
        {label} · {print.type}
      </dt>
      <dd className="font-mono text-xs break-all">{print.fingerprint}</dd>
    </div>
  );
}
