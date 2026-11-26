// Removing an environment. One with threads' workspaces on it asks whether to delete their folders
// on the machine first or leave them there; Mage closes the workspaces either way. A machine that
// does not answer the clean-up leaves the environment until it is removed keeping the folders.

import { FolderIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import type { EnvironmentHost } from "@/shared/environments.ts";
import { ApiError } from "@/web/api/api-errors";
import { type Choice, ChoiceList } from "@/web/components/choice-list";
import { ConfirmDialog } from "@/web/components/confirm-dialog";
import { FieldError } from "@/web/components/ui/field";
import { useRemoveHost } from "@/web/environments/mutations";

type Workspaces = "clean" | "keep";

const CHOICES: Choice<Workspaces>[] = [
  {
    value: "clean",
    label: "Clean up workspaces",
    description: "Delete their folders on the machine.",
    icon: Trash2Icon,
  },
  {
    value: "keep",
    label: "Keep workspaces",
    description: "Leave their folders on the machine.",
    icon: FolderIcon,
  },
];

export function HostRemoveDialog({
  host,
  open,
  onOpenChange,
}: {
  host: EnvironmentHost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const removal = useRemoveHost();
  const [workspaces, setWorkspaces] = useState<Workspaces>("clean");
  const count = host.workspaces;
  // The machine did not answer the clean-up: what is left is removing it with the folders kept.
  const unanswered =
    removal.error instanceof ApiError && removal.error.field === "workspaces"
      ? removal.error.message
      : null;
  const remove = (choice: Workspaces) =>
    removal.mutate({ id: host.id, workspaces: choice }, { onSuccess: () => onOpenChange(false) });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          removal.reset();
          setWorkspaces("clean");
        }
      }}
      title={`Remove ${host.name}?`}
      description={
        count === 0
          ? "Threads lose their workspaces on it."
          : count === 1
            ? "1 thread has a workspace on it."
            : `${count} threads have workspaces on it.`
      }
      // Shown at the choice when there is one; a host left only closing workspaces has none.
      error={unanswered && count > 0 ? undefined : removal.error?.message}
      {...(removal.isPending && workspaces === "clean" && count > 0
        ? { pending: "Cleaning up…" }
        : {})}
      disabled={removal.isPending}
      action={unanswered ? "Remove and keep folders" : "Remove"}
      onConfirm={() => remove(unanswered ? "keep" : workspaces)}
    >
      {count > 0 && (
        <div className="flex flex-col gap-2">
          <ChoiceList
            heading="Workspaces"
            value={workspaces}
            choices={CHOICES}
            disabled={removal.isPending}
            onChange={(next) => {
              setWorkspaces(next);
              removal.reset();
            }}
          />
          <FieldError>{unanswered}</FieldError>
        </div>
      )}
    </ConfirmDialog>
  );
}
