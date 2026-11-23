// The dialog where a person chooses how much of a space reaches them, opened from the sidebar's
// space section, and lets this browser show pop-ups. Each change applies at once.

import { useQuery } from "@tanstack/react-query";

import type { Level } from "@/shared/space-level.ts";
import { ResponsiveDialog, ResponsiveDialogContent } from "@/web/components/responsive-dialog";
import { SegmentedControl } from "@/web/components/segmented-control";
import { Button } from "@/web/components/ui/button";
import { DialogClose, DialogFooter, DialogHeader, DialogTitle } from "@/web/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/web/components/ui/field";
import { usePopupPermission } from "@/web/lib/popup-permission";
import { SettingsSwitch } from "@/web/shell/settings-switch";
import { useSetSpaceLevel } from "@/web/spaces/mutations";
import { spaceLevelQuery } from "@/web/spaces/queries";

const LEVELS: { value: Level; label: string; line: string }[] = [
  { value: "all", label: "All", line: "New threads show in Unread" },
  { value: "followed", label: "Followed", line: "Only threads you follow" },
  { value: "mute", label: "Mute", line: "Nothing from this space" },
];

export function LevelDialog({
  spaceId,
  open,
  onOpenChange,
}: {
  spaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const level = useQuery({ ...spaceLevelQuery(spaceId), enabled: open });
  const set = useSetSpaceLevel(spaceId);
  const current = level.data?.level ?? "followed";
  const popups = usePopupPermission();

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        set.reset();
      }}
    >
      <ResponsiveDialogContent>
        <DialogHeader>
          <DialogTitle>Notifications</DialogTitle>
        </DialogHeader>
        <FieldGroup className="py-4">
          <Field>
            <SegmentedControl
              label="Level"
              options={LEVELS}
              value={current}
              onChange={(next) => set.mutate({ level: next })}
            />
            <FieldDescription>
              {LEVELS.find((option) => option.value === current)?.line}
            </FieldDescription>
            <FieldError>{set.error?.message ?? level.error?.message}</FieldError>
          </Field>
          <SettingsSwitch
            label="Follow all new threads"
            description="Threads started from now on"
            checked={level.data?.followNew ?? false}
            disabled={!level.data || set.isPending}
            onChange={(followNew) => set.mutate({ followNew })}
          />
          {popups.state !== "unsupported" && (
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel>Browser notifications</FieldLabel>
                <FieldDescription>
                  {popups.state === "denied" ? "Blocked in browser settings" : "For this browser"}
                </FieldDescription>
              </FieldContent>
              <Button
                variant="outline"
                disabled={popups.state !== "default"}
                onClick={() => void popups.ask()}
              >
                {popups.state === "granted" ? "Notifications enabled" : "Enable notifications"}
              </Button>
            </Field>
          )}
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
        </DialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
