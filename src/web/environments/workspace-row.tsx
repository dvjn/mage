// One open workspace in the Workspaces card: its thread, or "Private thread" when the reader may
// not read it, the host it is on and when it opened, with a menu to close it. One closing shows so
// until its folder is deleted.

import { Link } from "@tanstack/react-router";
import { XCircleIcon } from "lucide-react";
import { useState } from "react";

import type { ThreadWorkspace } from "@/shared/environments.ts";
import { ConfirmDialog } from "@/web/components/confirm-dialog";
import { MoreMenu } from "@/web/components/more-menu";
import { Time } from "@/web/components/time";
import { DropdownMenuItem } from "@/web/components/ui/dropdown-menu";
import { useCloseWorkspace } from "@/web/environments/mutations";
import { ThreadTitle } from "@/web/threads/thread-title";
import { RowBadge } from "@/web/shell/settings-row";

export function WorkspaceRow({
  workspace,
  canClose,
}: {
  workspace: ThreadWorkspace;
  canClose: boolean;
}) {
  const closing = useCloseWorkspace();
  const [confirming, setConfirming] = useState(false);
  const { thread, host } = workspace;
  const name = thread ? (thread.title ?? "Untitled") : "Private thread";
  return (
    <li aria-label={name} className="group flex min-h-8 items-start gap-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          {thread ? (
            <Link
              to="/t/$threadId"
              params={{ threadId: thread.id }}
              className="truncate text-sm font-semibold underline-offset-2 hover:underline"
            >
              <ThreadTitle thread={{ title: name, untitled: thread.title === null }} />
            </Link>
          ) : (
            <span className="truncate text-sm font-semibold">{name}</span>
          )}
          {workspace.status === "closing" && <RowBadge tone="quiet">Closing</RowBadge>}
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {host.name}
          {workspace.openedAt && (
            <>
              {" · Opened "}
              <Time iso={workspace.openedAt} />
            </>
          )}
        </p>
      </div>
      <MoreMenu
        row
        name={name}
        empty={!canClose || workspace.status === "closing"}
        destructive={
          <DropdownMenuItem variant="destructive" onClick={() => setConfirming(true)}>
            <XCircleIcon />
            Close
          </DropdownMenuItem>
        }
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          setConfirming(open);
          if (!open) closing.reset();
        }}
        title="Close workspace?"
        description={`Its folder and files on ${host.name} are deleted.`}
        error={closing.error?.message}
        disabled={closing.isPending}
        action="Close"
        onConfirm={() => closing.mutate(workspace.id, { onSuccess: () => setConfirming(false) })}
      />
    </li>
  );
}
