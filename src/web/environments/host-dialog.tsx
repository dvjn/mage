// Adding a host step by step: its name and what it is for; where Mage reaches it and the user it
// signs in as, which starts a draft on the server with the host key it answered with and a
// keypair Mage made; and access, where the user accepts that key, by a command run on the host
// or with the user's password, until a check signs in. Only then is the host added, ready. The
// password is held only while typed and sent once. Opened on a host that is not ready, the
// dialog is its access, with the password first.

import { CheckCircle2Icon, Loader2Icon, XCircleIcon } from "lucide-react";
import { type ComponentProps, type FormEvent, useId, useState } from "react";

import {
  authorizeCommand,
  DEFAULT_WORKSPACE_FOLDER,
  type DraftAccess,
  type EnvironmentHost,
  type HostDraft,
  type HostFields,
  hostFieldsSchema,
} from "@/shared/environments.ts";
import { ApiError } from "@/web/api/api-errors";
import { CopyField } from "@/web/components/copy-button";
import {
  PendingButton,
  type RailStep,
  StepBody,
  StepDialog,
  StepDone,
  StepFooter,
  StepForm,
} from "@/web/components/step-dialog";
import { Button } from "@/web/components/ui/button";
import { DialogClose } from "@/web/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/web/components/ui/field";
import { Input } from "@/web/components/ui/input";
import { Textarea } from "@/web/components/ui/textarea";
import {
  useAddHost,
  useCheckHost,
  useCheckHostDraft,
  useInstallDraftKey,
  useInstallHostKey,
  useStartHostDraft,
} from "@/web/environments/mutations";
import type { Scope } from "@/web/shell/scope";

type Step = "details" | "connect" | "access" | "ready";
const STEPS: { step: Exclude<Step, "ready">; label: string }[] = [
  { step: "details", label: "Details" },
  { step: "connect", label: "Connect" },
  { step: "access", label: "Access" },
];

// How access is given: chosen first, then by hand with the key, or with the password.
type Way = "choose" | "key" | "password";

type FieldKey = keyof HostFields;
type FieldErrors = Partial<Record<FieldKey, string>>;
// The fields each step asks for, and the step a field is on.
const FIELDS: Record<"details" | "connect", FieldKey[]> = {
  details: ["name", "description"],
  connect: ["address", "port", "login"],
};
const STEP_OF: Record<FieldKey, Step> = {
  name: "details",
  description: "details",
  address: "connect",
  port: "connect",
  login: "connect",
  workspaceFolder: "connect",
};

// The first problem with each of the given fields, by the rules the server holds them to.
function fieldErrorsOf(input: unknown, keys: FieldKey[]): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of hostFieldsSchema.safeParse(input).error?.issues ?? []) {
    const key = issue.path[0] as FieldKey;
    if (keys.includes(key)) errors[key] ??= issue.message;
  }
  return errors;
}

// Marks a control invalid and points it at its hint and its problem.
function described(id: string, hint: boolean, error?: string | null) {
  const ids = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return { "aria-invalid": !!error || undefined, "aria-describedby": ids || undefined };
}

// A text field with its problem under it.
function HostField({
  id,
  label,
  error,
  className,
  ...props
}: { id: string; label: string; error?: string } & ComponentProps<typeof Input>) {
  return (
    <Field className={className} data-invalid={!!error}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} autoComplete="off" {...described(id, false, error)} {...props} />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </Field>
  );
}

// How a call on the host went: its icon and word, and what it is about.
function StatusLine({ state, children }: { state: "working" | "ok" | "failed"; children: string }) {
  return (
    <div role="status" className="flex min-w-0 items-start gap-2 text-sm">
      {state === "working" ? (
        <Loader2Icon className="mt-0.5 size-4 shrink-0 animate-spin text-info" />
      ) : state === "ok" ? (
        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
      ) : (
        <XCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
      )}
      <span className={state === "failed" ? "text-destructive" : undefined}>{children}</span>
    </div>
  );
}

export function HostDialog({
  scope,
  host: opened,
  open,
  onOpenChange,
}: {
  scope: Scope;
  // The host to open on, at its access with the password; none to add one.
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
  const [errors, setErrors] = useState<FieldErrors>({});
  // The draft the server holds for the host, and the user, address and port it was started for.
  const [draft, setDraft] = useState<(HostDraft & { where: string }) | null>(null);
  // Reaching the host failed, as opposed to a field that does not hold.
  const [unreachable, setUnreachable] = useState(false);
  // How the last check or install went.
  const [access, setAccess] = useState<DraftAccess | null>(null);
  // The host once added.
  const [added, setAdded] = useState<EnvironmentHost | null>(null);
  // The step the dialog is at; none for where it opens.
  const [step, setStep] = useState<Step | null>(null);
  const [way, setWay] = useState<Way | null>(null);
  const [password, setPassword] = useState("");
  const [installError, setInstallError] = useState<string | null>(null);
  const start = useStartHostDraft(scope);
  const checkDraft = useCheckHostDraft();
  const installDraft = useInstallDraftKey();
  const add = useAddHost(scope);
  const checkHost = useCheckHost();
  const installHost = useInstallHostKey();
  const at: Step = step ?? (opened ? "access" : "details");
  const chosen: Way = way ?? (opened ? "password" : "choose");
  const input = { name, description, address, port: Number(port), login };
  // What a draft was for: changing the user, address or port needs a new one.
  const where = `${login.trim()}@${address.trim()}:${Number(port)}`;
  const connected = draft?.where === where;
  const works = access?.ok === true;
  const failed = access?.ok === false;
  const checking = checkDraft.isPending || checkHost.isPending;
  const installing = installDraft.isPending || installHost.isPending;
  // Who Mage signs in as.
  const user = opened?.login ?? login.trim();
  const canInstallKey = opened ? opened.canInstallKey : (draft?.canInstallKey ?? false);

  // Resetting the mutations also drops the callbacks of calls still under way, so an answer that
  // comes after the dialog closed does not reach the next host it opens on.
  function reset() {
    setName("");
    setDescription("");
    setAddress("");
    setPort("22");
    setLogin("");
    setErrors({});
    setDraft(null);
    setUnreachable(false);
    setAccess(null);
    setAdded(null);
    setStep(null);
    setWay(null);
    forgetPassword();
    start.reset();
    checkDraft.reset();
    installDraft.reset();
    add.reset();
    checkHost.reset();
    installHost.reset();
  }

  function forgetPassword() {
    setPassword("");
    setInstallError(null);
  }

  function focus(key: FieldKey) {
    // After the step it is on has rendered.
    requestAnimationFrame(() => document.getElementById(`${id}-${key}`)?.focus());
  }

  // The step's fields hold; otherwise their problems show and the first gets focus.
  function valid(keys: FieldKey[]) {
    const found = fieldErrorsOf(input, keys);
    setErrors(found);
    const first = keys.find((key) => found[key]);
    if (first) focus(first);
    return !first;
  }

  // A refusal about one of the host's fields shows at it, on its step.
  function refusedAt(error: Error) {
    const field = error instanceof ApiError ? error.field : undefined;
    if (!field || !(field in STEP_OF)) return false;
    setErrors({ [field]: error.message });
    setStep(STEP_OF[field as FieldKey]);
    focus(field as FieldKey);
    return true;
  }

  // Typing in a field clears what was wrong with it.
  function edit(key: FieldKey, set: (value: string) => void) {
    return (value: string) => {
      set(value);
      setErrors((errors) => ({ ...errors, [key]: undefined }));
      if (STEP_OF[key] === "connect") setUnreachable(false);
    };
  }

  function next(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (valid(FIELDS.details)) setStep("connect");
  }

  // Reaches the host and starts its draft, for what the fields say now.
  function connect() {
    if (!valid(FIELDS.connect)) return;
    const asked = where;
    start.mutate(
      { address, port: Number(port), login, workspaceFolder: DEFAULT_WORKSPACE_FOLDER },
      {
        onSuccess: (started) => {
          setDraft({ ...started, where: asked });
          setAccess(null);
          setWay(null);
        },
        onError: (error) => {
          if (!refusedAt(error)) return;
          setUnreachable(true);
          start.reset();
        },
      },
    );
  }

  // Next once connected; Enter before that connects.
  function connectSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (connected) setStep("access");
    else if (!start.isPending) connect();
  }

  function check() {
    if (opened) {
      checkHost.mutate(opened.id, {
        onSuccess: (host) => setAccess({ ok: host.status === "ready", error: host.error }),
      });
    } else if (draft) {
      checkDraft.mutate(draft.id, { onSuccess: setAccess });
    }
  }

  // Installing checks the host too.
  function installKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInstallError(null);
    const done = {
      onError: (error: Error) => setInstallError(error.message),
    };
    if (opened) {
      installHost.mutate(
        { id: opened.id, password },
        {
          ...done,
          onSuccess: (host) => {
            forgetPassword();
            setAccess({ ok: host.status === "ready", error: host.error });
          },
          onSettled: () => installHost.reset(),
        },
      );
    } else if (draft) {
      installDraft.mutate(
        { id: draft.id, password },
        {
          ...done,
          onSuccess: (result) => {
            forgetPassword();
            setAccess(result);
          },
          onSettled: () => installDraft.reset(),
        },
      );
    }
  }

  function addHost() {
    if (!draft) return;
    add.mutate(
      { draftId: draft.id, name: name.trim(), description: description.trim() },
      {
        onSuccess: (host) => {
          setAdded(host);
          setStep("ready");
        },
        onError: (error) => {
          if (refusedAt(error)) add.reset();
        },
      },
    );
  }

  function choose(next: Way) {
    forgetPassword();
    setWay(next);
  }

  const index = at === "ready" ? STEPS.length : STEPS.findIndex((s) => s.step === at);
  const answers: Partial<Record<Step, string>> = opened
    ? {
        details: opened.name,
        connect: `${opened.login}@${opened.address}${opened.port !== 22 ? `:${opened.port}` : ""}`,
      }
    : {
        details: name.trim(),
        connect: `${login.trim()}@${address.trim()}${Number(port) !== 22 ? `:${port}` : ""}`,
      };
  // A step is marked failed for what went wrong on the host, not for a field that does not hold.
  const failedAt: Partial<Record<Step, boolean>> = {
    connect: at === "connect" && unreachable,
    access: at === "access" && failed,
  };
  const rail: RailStep[] = STEPS.map(({ step: s, label }, i) => {
    const done = i < index || (s === "access" && works);
    return {
      label,
      state: failedAt[s] ? "failed" : done ? "done" : i === index ? "current" : "todo",
      ...(done && answers[s] && { answer: answers[s] }),
    };
  });
  const descriptions: Record<Step, string | undefined> = {
    details: "A machine the agent works on over SSH.",
    connect: "Where Mage reaches it, and who it signs in as.",
    access:
      chosen === "choose"
        ? `Check the host key, then let Mage sign in as ${user}.`
        : `Let Mage sign in as ${user}.`,
    ready: undefined,
  };
  const cancel = (
    <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
  );
  const back = (to: Step, disabled: boolean) => (
    <Button type="button" variant="outline" disabled={disabled} onClick={() => setStep(to)}>
      Back
    </Button>
  );
  const hostKey = draft && (
    <Field>
      <FieldLabel htmlFor={`${id}-fingerprint`}>Host key</FieldLabel>
      <CopyField
        id={`${id}-fingerprint`}
        label="Host key"
        value={draft.fingerprint}
        copyLabel="Copy host key"
      />
    </Field>
  );
  // Adding the host, or for one already added, closing once its access works.
  const finish = opened ? (
    <DialogClose render={<Button type="button" disabled={!works} />}>Done</DialogClose>
  ) : (
    <PendingButton
      type="button"
      pending={add.isPending}
      pendingLabel="Adding…"
      disabled={!works}
      onClick={addHost}
    >
      Add host
    </PendingButton>
  );

  return (
    <StepDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
      title={opened ? opened.name : "Add host"}
      description={descriptions[at]}
      steps={rail}
    >
      {at === "details" && (
        <StepForm onSubmit={next}>
          <StepBody>
            <FieldGroup>
              <HostField
                id={`${id}-name`}
                label="Name"
                error={errors.name}
                value={name}
                onChange={(event) => edit("name", setName)(event.target.value)}
                placeholder="build-box"
                maxLength={63}
                autoFocus
              />
              <Field data-invalid={!!errors.description}>
                <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
                <Textarea
                  id={`${id}-description`}
                  rows={2}
                  className="min-h-16 resize-none"
                  value={description}
                  onChange={(event) => edit("description", setDescription)(event.target.value)}
                  placeholder="Optional"
                  maxLength={200}
                  {...described(`${id}-description`, true, errors.description)}
                />
                <FieldDescription id={`${id}-description-hint`}>
                  The agent reads this to decide when to use the host.
                </FieldDescription>
                <FieldError id={`${id}-description-error`}>{errors.description}</FieldError>
              </Field>
            </FieldGroup>
          </StepBody>
          <StepFooter left={cancel}>
            <Button type="submit" disabled={!name.trim()}>
              Next
            </Button>
          </StepFooter>
        </StepForm>
      )}
      {at === "connect" && (
        <StepForm onSubmit={connectSubmit}>
          <StepBody>
            <FieldGroup>
              <div className="flex items-start gap-2">
                <HostField
                  id={`${id}-address`}
                  label="Address"
                  className="flex-1"
                  error={errors.address}
                  value={address}
                  onChange={(event) => edit("address", setAddress)(event.target.value)}
                  placeholder="build.example.com"
                  spellCheck={false}
                  autoFocus
                />
                <HostField
                  id={`${id}-port`}
                  label="Port"
                  className="w-24"
                  error={errors.port}
                  inputMode="numeric"
                  value={port}
                  onChange={(event) => edit("port", setPort)(event.target.value.replace(/\D/g, ""))}
                />
              </div>
              <HostField
                id={`${id}-login`}
                label="User"
                error={errors.login}
                value={login}
                onChange={(event) => edit("login", setLogin)(event.target.value)}
                placeholder="admin"
                spellCheck={false}
              />
            </FieldGroup>
            <FieldError>{start.error?.message}</FieldError>
          </StepBody>
          <StepFooter left={back("details", start.isPending)}>
            {connected ? (
              <StepDone>Connected</StepDone>
            ) : (
              <PendingButton
                type="button"
                variant="outline"
                pending={start.isPending}
                pendingLabel="Connecting…"
                disabled={!address.trim() || !Number(port) || !login.trim()}
                onClick={connect}
              >
                Connect
              </PendingButton>
            )}
            <Button type="submit" disabled={!connected}>
              Next
            </Button>
          </StepFooter>
        </StepForm>
      )}
      {at === "access" && chosen === "choose" && (
        <>
          <StepBody>
            {hostKey}
            <div className="flex gap-2">
              {canInstallKey && (
                <Button type="button" variant="outline" onClick={() => choose("password")}>
                  Add using password
                </Button>
              )}
              <Button type="button" variant="outline" onClick={() => choose("key")}>
                Add manually
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">Details can't be changed after adding.</p>
          </StepBody>
          <StepFooter left={back("connect", false)} />
        </>
      )}
      {at === "access" && chosen === "key" && (
        <>
          <StepBody>
            {hostKey}
            <Field>
              <FieldLabel htmlFor={`${id}-command`}>Run this on the host as {user}:</FieldLabel>
              <CopyField
                id={`${id}-command`}
                label="Command"
                value={authorizeCommand(draft?.publicKey ?? opened?.publicKey ?? "")}
                copyLabel="Copy command"
              />
              <FieldDescription>Then check access.</FieldDescription>
            </Field>
            {failed && <StatusLine state="failed">{`Failed · ${access.error}`}</StatusLine>}
            <FieldError>{(checkDraft.error ?? checkHost.error)?.message}</FieldError>
          </StepBody>
          <StepFooter
            left={
              canInstallKey &&
              !works && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={checking}
                  onClick={() => choose("password")}
                >
                  Use a password
                </Button>
              )
            }
          >
            {works ? (
              <StepDone>Access works</StepDone>
            ) : (
              <PendingButton
                type="button"
                variant="outline"
                pending={checking}
                pendingLabel="Checking…"
                onClick={check}
              >
                {failed ? "Check again" : "Check access"}
              </PendingButton>
            )}
            {finish}
          </StepFooter>
        </>
      )}
      {at === "access" && chosen === "password" && (
        <StepForm onSubmit={installKey}>
          <StepBody>
            <Field data-invalid={!!installError}>
              <FieldLabel htmlFor={`${id}-password`}>Password for {user}</FieldLabel>
              <Input
                id={`${id}-password`}
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="off"
                autoFocus
                disabled={works}
                {...described(`${id}-password`, true, installError)}
              />
              <FieldDescription id={`${id}-password-hint`}>
                Used once to add the key. Not kept.
              </FieldDescription>
              <FieldError id={`${id}-password-error`}>{installError}</FieldError>
            </Field>
            {failed && <StatusLine state="failed">{`Failed · ${access.error}`}</StatusLine>}
          </StepBody>
          <StepFooter
            left={
              !works && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={installing}
                  onClick={() => choose("key")}
                >
                  Use the key
                </Button>
              )
            }
          >
            {works ? (
              <StepDone>Access works</StepDone>
            ) : (
              <PendingButton
                type="submit"
                variant="outline"
                pending={installing}
                pendingLabel="Installing…"
                disabled={!password}
              >
                Install key
              </PendingButton>
            )}
            {finish}
          </StepFooter>
        </StepForm>
      )}
      {at === "ready" && added && (
        <>
          <StepBody>
            <StatusLine state="ok">Ready · Threads can open workspaces on it.</StatusLine>
          </StepBody>
          <StepFooter>
            <DialogClose render={<Button type="button" />}>Done</DialogClose>
          </StepFooter>
        </>
      )}
    </StepDialog>
  );
}
