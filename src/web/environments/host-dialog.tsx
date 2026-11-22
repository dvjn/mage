// Adding a host in two steps: where Mage logs in, then the public key Mage made for it to
// authorize there, and checking the connection. Closing after the first step leaves the host to
// check later.

import { PlugZapIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import type { EnvironmentHost } from "@/shared/environments.ts";
import { CopyButton } from "@/web/components/copy-button";
import { ResponsiveDialog, ResponsiveDialogContent } from "@/web/components/responsive-dialog";
import { Button } from "@/web/components/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/web/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/web/components/ui/field";
import { Input } from "@/web/components/ui/input";
import { Textarea } from "@/web/components/ui/textarea";
import { HostStatus } from "@/web/environments/host-row";
import { useAddHost, useCheckHost } from "@/web/environments/mutations";
import type { Scope } from "@/web/shell/scope";

// Both steps keep one height, so the dialog does not jump between them.
const STEP = "flex min-h-80 flex-col gap-4";

export function HostDialog({
  scope,
  open,
  onOpenChange,
}: {
  scope: Scope;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("22");
  const [login, setLogin] = useState("");
  const [added, setAdded] = useState<EnvironmentHost | null>(null);
  const add = useAddHost(scope);
  const check = useCheckHost();
  const host = check.data ?? added;

  function reset() {
    setName("");
    setDescription("");
    setAddress("");
    setPort("22");
    setLogin("");
    setAdded(null);
    add.reset();
    check.reset();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await add
      .mutateAsync({
        name: name.trim(),
        description: description.trim(),
        address: address.trim(),
        port: Number(port),
        login: login.trim(),
      })
      .catch(() => null);
    if (saved) setAdded(saved);
  }

  const missing = !name.trim() || !address.trim() || !login.trim() || !Number(port);
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
    >
      <ResponsiveDialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add host</DialogTitle>
          <DialogDescription>
            {host
              ? `Add this key to ${host.login}'s authorized_keys on ${host.address}.`
              : "A machine reached over SSH whose user has passwordless sudo."}
          </DialogDescription>
        </DialogHeader>
        {host ? (
          <div className={STEP}>
            <Field>
              <FieldLabel htmlFor={`${id}-key`}>Public key</FieldLabel>
              <div className="flex items-start gap-2">
                <Textarea
                  id={`${id}-key`}
                  readOnly
                  value={host.publicKey}
                  className="min-w-0 flex-1 resize-none font-mono break-all"
                  onFocus={(event) => event.target.select()}
                />
                <CopyButton value={host.publicKey} label="Copy public key" size="icon-sm" />
              </div>
            </Field>
            <div className="flex min-h-8 items-center gap-2 text-sm">
              <HostStatus host={host} checking={check.isPending} />
              {!check.isPending && host.status === "failed" && (
                <span role="alert" className="min-w-0 text-destructive">
                  {host.error}
                </span>
              )}
            </div>
            <FieldError>{check.error?.message}</FieldError>
            <DialogFooter className="mt-auto">
              <DialogClose render={<Button type="button" variant="outline" />}>Done</DialogClose>
              <Button
                type="button"
                disabled={check.isPending}
                onClick={() => check.mutate(host.id)}
              >
                <PlugZapIcon />
                Check connection
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form className={STEP} onSubmit={(event) => void submit(event)}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
                <Input
                  id={`${id}-name`}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="build-box"
                  maxLength={63}
                  autoComplete="off"
                  autoFocus
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
                <Input
                  id={`${id}-description`}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="Optional"
                  maxLength={200}
                  autoComplete="off"
                />
              </Field>
              <div className="flex gap-2">
                <Field className="flex-1">
                  <FieldLabel htmlFor={`${id}-address`}>Address</FieldLabel>
                  <Input
                    id={`${id}-address`}
                    value={address}
                    onChange={(event) => setAddress(event.target.value)}
                    placeholder="build.example.com"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </Field>
                <Field className="w-24">
                  <FieldLabel htmlFor={`${id}-port`}>Port</FieldLabel>
                  <Input
                    id={`${id}-port`}
                    inputMode="numeric"
                    value={port}
                    onChange={(event) => setPort(event.target.value.replace(/\D/g, ""))}
                    autoComplete="off"
                  />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor={`${id}-login`}>User</FieldLabel>
                <Input
                  id={`${id}-login`}
                  value={login}
                  onChange={(event) => setLogin(event.target.value)}
                  placeholder="admin"
                  spellCheck={false}
                  autoComplete="off"
                />
              </Field>
              <FieldError>{add.error?.message}</FieldError>
            </FieldGroup>
            <DialogFooter className="mt-auto">
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={add.isPending || missing}>
                {add.isPending ? "Adding…" : "Add"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
