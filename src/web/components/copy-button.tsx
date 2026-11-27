// Copies a value to the clipboard, showing a check for two seconds after, as an icon or a labelled
// button, disabled while there is nothing to copy; and the field that holds a link, a key or a command with it.

import { cn } from "cn";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { WithTooltip } from "@/web/components/with-tooltip";
import { Button } from "@/web/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/web/components/ui/input-group";

export function CopyButton({
  value,
  label = "Copy",
  size = "icon-xs",
  icon = <CopyIcon />,
  className,
  children,
}: {
  value: string;
  label?: string;
  size?: "icon-xs" | "icon-sm";
  // What the button shows until it has copied.
  icon?: ReactNode;
  className?: string;
  // Its label, shown beside the icon on an outline button; none for an icon alone.
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <WithTooltip label={copied ? "Copied" : label}>
      <Button
        type="button"
        {...(children ? { variant: "outline" } : { size, variant: "ghost", "aria-label": label })}
        className={className}
        disabled={!value}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}
      >
        {copied ? <CheckIcon /> : icon}
        {children}
      </Button>
    </WithTooltip>
  );
}

// A read-only field on one line holding a link, or a key or command in a monospace font, cut with
// an ellipsis, selected on focus, with a button that copies it. A secret shown once says so.
export function CopyField({
  value,
  label,
  id,
  once,
  code,
  copyLabel = "Copy link",
  ...aria
}: {
  value: string;
  // What the field is called.
  label: string;
  id?: string;
  // What its button copies.
  copyLabel?: string;
  // The link cannot be seen again.
  once?: boolean;
  // A key or command, in a monospace font.
  code?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const field = {
    ...(id && { id }),
    "aria-label": label,
    value,
    onFocus: (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) =>
      event.currentTarget.select(),
    ...aria,
  };
  return (
    <>
      <InputGroup>
        <InputGroupInput
          {...field}
          readOnly
          className={cn("text-ellipsis", code && "font-mono text-xs md:text-xs")}
        />
        <InputGroupAddon align="inline-end">
          <CopyButton label={copyLabel} value={value} />
        </InputGroupAddon>
      </InputGroup>
      {once && <p className="text-xs text-muted-foreground">Copy it now: it is shown only once.</p>}
    </>
  );
}
