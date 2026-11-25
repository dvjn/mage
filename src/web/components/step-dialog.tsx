// The one dialog that goes step by step. On a wide screen it is a rail of the steps beside a pane
// holding the current one, at one size whatever the step; on a phone it is a sheet with a bar per
// step over the pane. The rail marks each step to do, current, done or failed, and shows a done
// step's answer under it. Each step renders its pane and its footer, which keeps one grammar:
// Cancel or Back on the left, one primary and at most one secondary on the right. A form step
// wraps both in StepForm, so its footer's buttons submit it.

import { CheckIcon, CircleIcon, Loader2Icon, XIcon } from "lucide-react";
import { cn } from "cn";
import {
  type ComponentProps,
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
} from "react";

import { ResponsiveDialog, ResponsiveDialogContent } from "@/web/components/responsive-dialog";
import { Button } from "@/web/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/web/components/ui/dialog";

export type StepState = "todo" | "current" | "done" | "failed";

export interface RailStep {
  label: string;
  state: StepState;
  // What was given on a done step.
  answer?: string;
}

// A bar per step, filled up to the current one. It is drawn only; the dialog says "Step n of m"
// to screen readers in its description.
export function StepProgress({ steps, at }: { steps: number; at: number }) {
  return (
    <ol aria-hidden className="flex gap-1 pt-1">
      {Array.from({ length: steps }, (_, i) => i + 1).map((n) => (
        <li key={n} className={cn("h-1 flex-1 rounded-full bg-muted", n <= at && "bg-primary")} />
      ))}
    </ol>
  );
}

function StepMark({ state }: { state: StepState }) {
  if (state === "done") return <CheckIcon className="size-4 text-success" />;
  if (state === "failed") return <XIcon className="size-4 text-destructive" />;
  return (
    <CircleIcon
      className={cn(
        "size-4",
        state === "current" ? "fill-primary text-primary" : "text-muted-foreground",
      )}
    />
  );
}

function StepRail({ steps }: { steps: RailStep[] }) {
  return (
    <ol aria-hidden className="hidden flex-col gap-3 border-r pr-4 [grid-area:rail] sm:flex">
      {steps.map((step) => (
        <li key={step.label} className="flex min-w-0 gap-2">
          <span className="mt-0.5 shrink-0">
            <StepMark state={step.state} />
          </span>
          <span className="flex min-w-0 flex-col">
            <span
              className={cn(
                "text-sm",
                step.state === "current" ? "font-medium" : "text-muted-foreground",
              )}
            >
              {step.label}
            </span>
            {step.answer && (
              <span className="truncate text-xs text-muted-foreground">{step.answer}</span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

// Whether the dialog's body is the tall one.
const Tall = createContext(false);

export function StepDialog({
  open,
  onOpenChange,
  title,
  description,
  steps,
  tall = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  // What the current step asks, in one line.
  description?: string;
  steps: RailStep[];
  // A body tall enough for long forms, kept within the screen.
  tall?: boolean;
  // The step's StepBody and StepFooter, or a StepForm holding them.
  children: ReactNode;
}) {
  const at =
    Math.max(
      steps.findIndex((step) => step.state === "current" || step.state === "failed"),
      0,
    ) + 1;
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="[grid-template-areas:'header'_'body'_'footer'] sm:max-w-2xl sm:grid-cols-[10rem_minmax(0,1fr)] sm:[grid-template-areas:'rail_header'_'rail_body'_'footer_footer']">
        <StepRail steps={steps} />
        <DialogHeader className="min-w-0 [grid-area:header]">
          <DialogTitle>{title}</DialogTitle>
          {/* Keeps its line when a step has no description, so the pane does not move. */}
          <DialogDescription className="min-h-5">
            <span className="sr-only">
              Step {at} of {steps.length}.{" "}
            </span>
            {description}
          </DialogDescription>
          <div className="sm:hidden">
            <StepProgress steps={steps.length} at={at} />
          </div>
        </DialogHeader>
        <Tall.Provider value={tall}>{children}</Tall.Provider>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

// The current step's content: on a wide screen every step has this one height, scrolling within.
export function StepBody({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-4 [grid-area:body] sm:overflow-y-auto",
        useContext(Tall) ? "sm:h-[min(32rem,calc(100svh-13rem))]" : "sm:h-72",
        className,
      )}
      {...props}
    />
  );
}

// A step that is a form: its body and footer stay in the dialog's layout.
export function StepForm({
  onSubmit,
  children,
}: {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
}) {
  return (
    <form className="contents" onSubmit={onSubmit}>
      {children}
    </form>
  );
}

export function StepFooter({ left, children }: { left?: ReactNode; children?: ReactNode }) {
  return (
    <DialogFooter className="[grid-area:footer]">
      {left && <div className="flex flex-col gap-2 sm:mr-auto sm:flex-row">{left}</div>}
      {children}
    </DialogFooter>
  );
}

// An action that worked, in its place: what it found, in the success colour, not pressed again.
export function StepDone({ children }: { children: ReactNode }) {
  return (
    <Button type="button" variant="outline" disabled className="text-success disabled:opacity-100">
      <CheckIcon />
      {children}
    </Button>
  );
}

// A button whose call is under way: off, with a spinner and what is happening.
export function PendingButton({
  pending,
  pendingLabel,
  children,
  disabled,
  ...props
}: { pending: boolean; pendingLabel: string } & ComponentProps<typeof Button>) {
  return (
    <Button disabled={disabled || pending} {...props}>
      {pending ? (
        <>
          <Loader2Icon aria-hidden className="animate-spin" />
          {pendingLabel}
        </>
      ) : (
        children
      )}
    </Button>
  );
}
