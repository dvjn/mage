// Installs a saved host's key with its login user's password, which is held only while typed and
// sent once; the host is checked with the key after.

import { type FormEvent, useId, useState } from "react";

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
import { useInstallHostKey } from "@/web/environments/mutations";
import { useToast } from "@/web/shell/toaster";

export function HostPasswordDialog({
  host,
  open,
  onOpenChange,
}: {
  host: EnvironmentHost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const toast = useToast();
  const install = useInstallHostKey();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  function close(next: boolean) {
    onOpenChange(next);
    if (!next) {
      setPassword("");
      setError(null);
      install.reset();
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    install.mutate(
      { id: host.id, password },
      {
        onSuccess: (checked) => {
          setPassword("");
          if (checked.status !== "ready") return setError(checked.error);
          toast(`${checked.name} is ready`, "info");
          close(false);
        },
        onError: (failed) => setError(failed.message),
        onSettled: () => install.reset(),
      },
    );
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={close}>
      <ResponsiveDialogContent className="sm:max-w-120">
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{host.name}</DialogTitle>
            <DialogDescription>Install the key with the password.</DialogDescription>
          </DialogHeader>
          <Field data-invalid={!!error}>
            <FieldLabel htmlFor={`${id}-password`}>Password for {host.login}</FieldLabel>
            <Input
              id={`${id}-password`}
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="off"
              autoFocus
              disabled={install.isPending}
              aria-invalid={!!error || undefined}
              aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
            />
            <FieldDescription id={`${id}-hint`}>
              Used once to add the key. Not kept.
            </FieldDescription>
            <FieldError id={`${id}-error`}>{error}</FieldError>
          </Field>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <PendingButton
              type="submit"
              pending={install.isPending}
              pendingLabel="Installing…"
              disabled={!password}
            >
              Install key
            </PendingButton>
          </DialogFooter>
        </form>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
