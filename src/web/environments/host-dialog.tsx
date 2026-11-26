// Adding a host in one form: who signs in where, the command that authorizes the key made for it,
// its name, and where its workspaces go. Adding logs in there first; until that works nothing is
// kept, and what failed is marked at its field. Once added, the dialog sums up the host.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2Icon } from "lucide-react";
import { type ComponentProps, type FormEvent, type ReactNode, useId, useState } from "react";

import {
  authorizeCommand,
  DEFAULT_WORKSPACE_FOLDER,
  type EnvironmentHost,
  type HostFields,
  hostFieldsSchema,
} from "@/shared/environments.ts";
import { ApiError } from "@/web/api/api-errors";
import { CopyField } from "@/web/components/copy-button";
import { ResponsiveDialog, ResponsiveDialogContent } from "@/web/components/responsive-dialog";
import { PendingButton } from "@/web/components/step-dialog";
import { Button } from "@/web/components/ui/button";
import { DialogClose, DialogFooter, DialogHeader, DialogTitle } from "@/web/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/web/components/ui/field";
import { Input } from "@/web/components/ui/input";
import { useAddHost } from "@/web/environments/mutations";
import { hostDraftQuery } from "@/web/environments/queries";
import type { Scope } from "@/web/shell/scope";
import { useToast } from "@/web/shell/toaster";

// The fields the form asks for, and what the server refuses besides: the machine not answering
// where it was told, and the machine refusing the key.
type FieldKey = Exclude<keyof HostFields, "description">;
type ErrorKey = FieldKey | "connection" | "key";
type Errors = Partial<Record<ErrorKey, string>>;
const FIELDS: FieldKey[] = ["login", "address", "port", "name", "workspaceFolder"];
// The errors that stand under the user, host and port, and the field each is at.
const WHERE: ErrorKey[] = ["login", "address", "port", "connection"];
const FOCUS: Record<ErrorKey, FieldKey | "key"> = {
  login: "login",
  address: "address",
  port: "port",
  connection: "address",
  name: "name",
  workspaceFolder: "workspaceFolder",
  key: "key",
};

// The first problem with each field, by the rules the server holds them to.
function fieldErrorsOf(input: unknown): Errors {
  const errors: Errors = {};
  for (const issue of hostFieldsSchema.safeParse(input).error?.issues ?? []) {
    const key = issue.path[0] as FieldKey;
    if (FIELDS.includes(key)) errors[key] ??= issue.message;
  }
  return errors;
}

// Marks a control invalid and points it at the problem shown for it.
function invalid(errorId: string, error: string | undefined) {
  return error ? { "aria-invalid": true as const, "aria-describedby": errorId } : {};
}

// A text field of the form, in a monospace font when it holds what a machine reads.
function TextField({
  id,
  label,
  error,
  fieldClassName,
  ...props
}: {
  id: string;
  label: ReactNode;
  error?: string;
  fieldClassName?: string;
} & ComponentProps<typeof Input>) {
  return (
    <Field className={fieldClassName} data-invalid={!!error}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} autoComplete="off" spellCheck={false} {...props} />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </Field>
  );
}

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
  const queryClient = useQueryClient();
  const toast = useToast();
  const draft = useQuery({ ...hostDraftQuery(scope), enabled: open });
  const add = useAddHost(scope);
  const [login, setLogin] = useState("");
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("22");
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [added, setAdded] = useState<EnvironmentHost | null>(null);
  const user = login.trim();
  const busy = add.isPending;
  const whereError = WHERE.map((key) => errors[key]).find(Boolean);
  const whereErrorId = `${id}-where-error`;

  // Resetting the mutation also drops the callbacks of a call still under way, so an answer that
  // comes after the dialog closed does not reach the next time it opens.
  function reset() {
    setLogin("");
    setAddress("");
    setPort("22");
    setName("");
    setFolder("");
    setErrors({});
    setAdded(null);
    add.reset();
  }

  function focus(key: FieldKey | "key") {
    requestAnimationFrame(() => document.getElementById(`${id}-${key}`)?.focus());
  }

  // Typing in a field clears what was wrong with it; changing who signs in where clears what the
  // machine answered too.
  function edit(key: FieldKey, set: (value: string) => void) {
    return (value: string) => {
      set(value);
      setErrors((errors) => {
        const next = { ...errors, [key]: undefined };
        if (WHERE.includes(key)) Object.assign(next, { connection: undefined, key: undefined });
        return next;
      });
    };
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.data || busy) return;
    const input = {
      name,
      address,
      port: Number(port),
      login,
      description: "",
      workspaceFolder: folder.trim() || DEFAULT_WORKSPACE_FOLDER,
    };
    const found = fieldErrorsOf(input);
    setErrors(found);
    const first = FIELDS.find((key) => found[key]);
    if (first) return focus(first);
    add.mutate(
      { ...input, draftId: draft.data.id },
      {
        onSuccess: (host) => {
          setAdded(host);
          queryClient.removeQueries({ queryKey: hostDraftQuery(scope).queryKey });
        },
        onError: (error) => {
          const field = error instanceof ApiError ? (error.field as ErrorKey) : undefined;
          if (!field || !(field in FOCUS)) return toast(error.message);
          setErrors({ [field]: error.message });
          focus(FOCUS[field]);
          // The key is gone: a new one is shown, to authorize instead.
          if (field === "key") void draft.refetch();
        },
      },
    );
  }

  const where = (key: "login" | "address" | "port") =>
    invalid(whereErrorId, errors[key] ?? (key !== "login" ? errors.connection : undefined));

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
    >
      <ResponsiveDialogContent className="sm:max-w-120">
        {added ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle2Icon aria-hidden className="size-4 text-success" />
                {added.name} added
              </DialogTitle>
            </DialogHeader>
            <dl className="divide-y rounded-lg border">
              {[
                [
                  "Address",
                  `${added.login}@${added.address}${added.port !== 22 ? `:${added.port}` : ""}`,
                ],
                ["Workspace folder", added.workspaceFolder],
              ].map(([term, value]) => (
                <div key={term} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2 px-3 py-2">
                  <dt className="text-muted-foreground">{term}</dt>
                  <dd className="truncate font-mono text-xs leading-5">{value}</dd>
                </div>
              ))}
            </dl>
            <DialogFooter>
              <DialogClose render={<Button type="button" />}>Done</DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form className="contents" onSubmit={submit} noValidate>
            <DialogHeader>
              <DialogTitle>Add environment</DialogTitle>
            </DialogHeader>
            <FieldGroup className="gap-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-start gap-2">
                  <TextField
                    id={`${id}-login`}
                    label="User"
                    fieldClassName="w-26 shrink-0"
                    className="font-mono"
                    value={login}
                    onChange={(event) => edit("login", setLogin)(event.target.value)}
                    placeholder="user"
                    disabled={busy}
                    autoFocus
                    {...where("login")}
                  />
                  <TextField
                    id={`${id}-address`}
                    label="Host"
                    fieldClassName="min-w-0 flex-1"
                    className="font-mono"
                    value={address}
                    onChange={(event) => edit("address", setAddress)(event.target.value)}
                    placeholder="host or IP"
                    disabled={busy}
                    {...where("address")}
                  />
                  <TextField
                    id={`${id}-port`}
                    label="Port"
                    fieldClassName="w-18 shrink-0"
                    className="font-mono"
                    inputMode="numeric"
                    value={port}
                    onChange={(event) =>
                      edit("port", setPort)(event.target.value.replace(/\D/g, ""))
                    }
                    disabled={busy}
                    {...where("port")}
                  />
                </div>
                <FieldError id={whereErrorId}>{whereError}</FieldError>
              </div>
              <Field data-invalid={!!errors.key}>
                <FieldLabel htmlFor={`${id}-key`}>Public key</FieldLabel>
                <CopyField
                  id={`${id}-key`}
                  label="Public key"
                  code
                  value={draft.data ? authorizeCommand(draft.data.publicKey) : ""}
                  copyLabel="Copy command"
                  {...(errors.key && { "aria-invalid": true })}
                  aria-describedby={errors.key ? `${id}-key-error` : `${id}-key-hint`}
                />
                {!errors.key && (
                  <FieldDescription id={`${id}-key-hint`}>
                    Run on the machine as{" "}
                    {user ? <code className="font-mono text-xs">{user}</code> : "that user"}
                  </FieldDescription>
                )}
                <FieldError id={`${id}-key-error`}>{errors.key ?? draft.error?.message}</FieldError>
              </Field>
              <TextField
                id={`${id}-name`}
                label="Name"
                value={name}
                onChange={(event) => edit("name", setName)(event.target.value)}
                placeholder="build-box"
                maxLength={63}
                disabled={busy}
                error={errors.name}
                {...invalid(`${id}-name-error`, errors.name)}
              />
              <TextField
                id={`${id}-workspaceFolder`}
                label={
                  <>
                    Workspace folder
                    <span className="font-normal text-muted-foreground">· optional</span>
                  </>
                }
                value={folder}
                onChange={(event) => edit("workspaceFolder", setFolder)(event.target.value)}
                placeholder={DEFAULT_WORKSPACE_FOLDER}
                className="font-mono"
                disabled={busy}
                error={errors.workspaceFolder}
                {...invalid(`${id}-workspaceFolder-error`, errors.workspaceFolder)}
              />
            </FieldGroup>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <PendingButton
                type="submit"
                pending={busy}
                pendingLabel="Checking…"
                disabled={!draft.data || !user || !address.trim() || !Number(port) || !name.trim()}
              >
                Add environment
              </PendingButton>
            </DialogFooter>
          </form>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
