// Installs a host's key with its login user's password, which is held only while typed and sent
// once: in a dialog for a saved host, which is checked with the key after, or as a view of the
// Add dialog for one being added. A refused password is cleared, to be typed again.

import { type FormEvent, type ReactNode, useId, useState } from "react";

import type { EnvironmentHost } from "@/shared/environments.ts";
import { ResponsiveDialog, ResponsiveDialogContent } from "@/web/components/responsive-dialog";
import { PendingButton } from "@/web/components/step-dialog";
import { Button } from "@/web/components/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/web/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/web/components/ui/field";
import { Input } from "@/web/components/ui/input";
import { type KeyTarget, useInstallHostKey } from "@/web/environments/mutations";
import { useToast } from "@/web/shell/toaster";

// The password form: the dialog's header, the field and its footer. `back` is the footer's way
// out, given whether the form is pending.
export function HostPasswordForm({
  title,
  login,
  address,
  target,
  back,
  onInstalled,
}: {
  title: string;
  login: string;
  address: string;
  target: KeyTarget;
  back: (pending: boolean) => ReactNode;
  // Given the host as checked after, or null for a draft.
  onInstalled: (checked: EnvironmentHost | null) => string | null | void;
}) {
  const id = useId();
  const install = useInstallHostKey();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const busy = install.isPending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    install.mutate(
      { ...target, password },
      {
        onSuccess: (checked) => {
          setPassword("");
          const failed = onInstalled(checked);
          if (failed) setError(failed);
        },
        onError: (failed) => {
          setPassword("");
          setError(failed.message);
        },
        onSettled: () => install.reset(),
      },
    );
  }

  const mono = "font-mono text-[0.8125rem]";
  return (
    <form className="contents" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>Install the key with the password.</DialogDescription>
      </DialogHeader>
      <Field data-invalid={!!error}>
        <FieldLabel htmlFor={`${id}-password`} className="block">
          Password for <span className={mono}>{login}</span> on{" "}
          <span className={mono}>{address}</span>
        </FieldLabel>
        <Input
          id={`${id}-password`}
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="off"
          autoFocus
          disabled={busy}
          aria-invalid={!!error || undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
        />
        <FieldDescription id={`${id}-hint`}>Used once to add the key. Not kept.</FieldDescription>
        <FieldError id={`${id}-error`}>{error}</FieldError>
      </Field>
      <DialogFooter>
        {back(busy)}
        <PendingButton type="submit" pending={busy} pendingLabel="Installing…" disabled={!password}>
          Install key
        </PendingButton>
      </DialogFooter>
    </form>
  );
}

// The password form in a dialog of its own, for a saved host.
export function HostPasswordDialog({
  host,
  open,
  onOpenChange,
}: {
  host: EnvironmentHost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const toast = useToast();
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-120">
        <HostPasswordForm
          title={host.name}
          login={host.login}
          address={host.address}
          target={{ hostId: host.id }}
          back={() => (
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          )}
          onInstalled={(checked) => {
            if (checked && checked.status !== "ready") return checked.error;
            toast(`${host.name} is ready`, "info");
            onOpenChange(false);
          }}
        />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
