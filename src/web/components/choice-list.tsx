// A radio list under a heading, each choice with its icon and one line saying what it means, such
// as who a sharing level reaches. One the server does not offer is shown closed, and the chosen one
// can show a control of its own, such as what the org's members may do.

import type * as React from "react";
import type { ReactNode } from "react";

import { FieldLabel } from "@/web/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/web/components/ui/radio-group";

export interface Choice<T extends string> {
  value: T;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  // Set for a choice the reader may not make.
  closed?: boolean;
  // Shown under the choice while it is the chosen one.
  control?: ReactNode;
}

export function ChoiceList<T extends string>({
  heading,
  label,
  value,
  choices,
  disabled,
  onChange,
}: {
  heading: string;
  // The radio group's name for assistive tech, when it says more than the heading.
  label?: string;
  value: T;
  choices: Choice<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <section aria-label={heading} className="flex flex-col gap-2">
      <FieldLabel>{heading}</FieldLabel>
      <RadioGroup
        aria-label={label ?? heading}
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          const found = choices.find((choice) => choice.value === next);
          if (found && found.value !== value) onChange(found.value);
        }}
        className="gap-0 overflow-hidden rounded-lg border"
      >
        {choices.map(({ value: option, label: name, description, icon: Icon, closed, control }) => (
          <div
            key={option}
            className="group/choice border-b last:border-b-0 has-data-checked:bg-muted/50"
          >
            <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 has-data-disabled:cursor-not-allowed">
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground group-has-data-checked/choice:text-foreground" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className={`text-sm font-medium ${closed ? "text-muted-foreground" : ""}`}>
                  {name}
                </span>
                <span className="text-xs text-muted-foreground">{description}</span>
              </span>
              <RadioGroupItem
                value={option}
                aria-label={name}
                disabled={closed}
                className="mt-0.5"
              />
            </label>
            {option === value && control && <div className="px-3 pb-2.5 pl-10">{control}</div>}
          </div>
        ))}
      </RadioGroup>
    </section>
  );
}
