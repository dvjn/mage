// A question before something that cannot be taken back: what it does, why it might fail, and the
// one button that does it. It opens from its own trigger, or from wherever holds it open. While
// what it does is under way it stays open, its buttons off and the action saying what happens.

import { Loader2Icon } from "lucide-react";
import type * as React from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/web/components/ui/alert-dialog";
import { FieldError } from "@/web/components/ui/field";

export function ConfirmDialog({
  trigger,
  triggerLabel,
  open,
  onOpenChange,
  title,
  description,
  error,
  children,
  action,
  tone = "destructive",
  disabled,
  pending,
  onConfirm,
}: {
  // The element that opens it, and what it says.
  trigger?: React.ReactElement;
  triggerLabel?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: React.ReactNode;
  description: React.ReactNode;
  error?: React.ReactNode;
  // Asked for before it can be done, as a name to type.
  children?: React.ReactNode;
  action: string;
  // Destructive unless the action only adds or moves something.
  tone?: "default" | "destructive";
  disabled?: boolean;
  // What is happening while the action is under way.
  pending?: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && onOpenChange?.(next)}>
      {trigger && <AlertDialogTrigger render={trigger}>{triggerLabel}</AlertDialogTrigger>}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
          <FieldError>{error}</FieldError>
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={!!pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={tone} disabled={disabled || !!pending} onClick={onConfirm}>
            {pending ? (
              <>
                <Loader2Icon aria-hidden className="animate-spin" />
                {pending}
              </>
            ) : (
              action
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
