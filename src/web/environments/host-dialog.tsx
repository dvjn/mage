// Adding a host in two steps: where Mage logs in, then the public key Mage made for it to
// authorize there, and checking the connection. Closing after the first step leaves the host to
// check later. A host that is not ready may have its key installed with the login user's
// password, which is held only while typed and sent once; opened on a host, the dialog starts
// there.

import { KeyRoundIcon, PlugZapIcon } from "lucide-react";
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
import { useAddHost, useCheckHost, useInstallHostKey } from "@/web/environments/mutations";
import type { Scope } from "@/web/shell/scope";

// Every step keeps one height, so the dialog does not jump between them.
const STEP = "flex min-h-80 flex-col gap-4";

export function HostDialog({
  scope,
  host: opened,
  open,
  onOpenChange,
}: {
  scope: Scope;
  // The host to open on, at its password; none to add one.
  host?: EnvironmentHost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("22");
  const [login, setLogin] = useState("");
  // The host as the last add or install answered.
  const [shown, setShown] = useState<EnvironmentHost | null>(null);
  // The step a host is at; none for where the dialog opens.
  const [step, setStep] = useState<"key" | "password" | null>(null);
  const [password, setPassword] = useState("");
  const [installError, setInstallError] = useState<string | null>(null);
  const add = useAddHost(scope);
  const check = useCheckHost();
  const install = useInstallHostKey();
  const host = check.data ?? shown ?? opened ?? null;
  const entering = (step ?? (opened ? "password" : "key")) === "password";

  // Resetting the mutations also drops the callbacks of calls still under way, so an answer that
  // comes after the dialog closed does not reach the next host it opens on.
  function reset() {
    setName("");
    setDescription("");
    setAddress("");
    setPort("22");
    setLogin("");
    setShown(null);
    setStep(null);
    forgetPassword();
    add.reset();
    check.reset();
    install.reset();
  }

  function forgetPassword() {
    setPassword("");
    setInstallError(null);
  }

  function toKey() {
    setStep("key");
    forgetPassword();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    add.mutate(
      {
        name: name.trim(),
        description: description.trim(),
        address: address.trim(),
        port: Number(port),
        login: login.trim(),
      },
      { onSuccess: setShown },
    );
  }

  function installKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!host) return;
    setInstallError(null);
    install.mutate(
      { id: host.id, password },
      {
        onSuccess: (installed) => {
          check.reset();
          setShown(installed);
          toKey();
        },
        onError: (error) => setInstallError(error.message),
        onSettled: () => install.reset(),
      },
    );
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
          <DialogTitle>{opened ? opened.name : "Add host"}</DialogTitle>
          <DialogDescription>
            {host
              ? entering
                ? `Mage logs in as ${host.login} once to add the key. The password is not kept.`
                : `Add this key to ${host.login}'s authorized_keys on ${host.address}.`
              : "A machine reached over SSH whose user has passwordless sudo."}
          </DialogDescription>
        </DialogHeader>
        {host && entering ? (
          <form className={STEP} onSubmit={installKey}>
            <Field>
              <FieldLabel htmlFor={`${id}-password`}>Password</FieldLabel>
              <Input
                id={`${id}-password`}
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="off"
                autoFocus
              />
              <FieldError>{installError}</FieldError>
            </Field>
            <DialogFooter className="mt-auto">
              <Button type="button" variant="outline" onClick={toKey}>
                Back
              </Button>
              <Button type="submit" disabled={install.isPending || !password}>
                {install.isPending ? "Installing…" : "Install key"}
              </Button>
            </DialogFooter>
          </form>
        ) : host ? (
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
              {host.canInstallKey && (
                <Button
                  type="button"
                  variant="outline"
                  className="sm:mr-auto"
                  disabled={check.isPending}
                  onClick={() => setStep("password")}
                >
                  <KeyRoundIcon />
                  Enter password
                </Button>
              )}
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
          <form className={STEP} onSubmit={submit}>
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
