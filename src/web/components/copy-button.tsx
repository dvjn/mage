// Copies a value to the clipboard, showing a check for two seconds after; and the field that holds
// a link or a command with it.

import { CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { WithTooltip } from "@/web/components/with-tooltip";
import { Button } from "@/web/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupTextarea,
} from "@/web/components/ui/input-group";

export function CopyButton({
  value,
  label = "Copy",
  size = "icon-xs",
  icon = <CopyIcon />,
  className,
}: {
  value: string;
  label?: string;
  size?: "icon-xs" | "icon-sm";
  // What the button shows until it has copied.
  icon?: ReactNode;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <WithTooltip label={copied ? "Copied" : label}>
      <Button
        type="button"
        size={size}
        variant="ghost"
        aria-label={label}
        className={className}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}
      >
        {copied ? <CheckIcon /> : icon}
      </Button>
    </WithTooltip>
  );
}

// A read-only field holding a link, or a command shown whole in lines, selected on focus, with a
// button that copies it. A secret shown once says so.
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
  // A command, wrapped in full in a monospace font.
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
        {code ? (
          <InputGroupTextarea
            {...field}
            readOnly
            className="min-h-0 font-mono text-xs break-all md:text-xs"
          />
        ) : (
          <InputGroupInput {...field} readOnly className="text-ellipsis" />
        )}
        <InputGroupAddon align="inline-end" {...(code && { className: "self-start" })}>
          <CopyButton label={copyLabel} value={value} />
        </InputGroupAddon>
      </InputGroup>
      {once && <p className="text-xs text-muted-foreground">Copy it now: it is shown only once.</p>}
    </>
  );
}
