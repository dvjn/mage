// The composer's model and reasoning effort pickers, for a thread or a thread not made yet: each
// shows the thread's own choice, or "Default · X" while it follows its space's, then its org's, and
// offers that default first. Model and effort go together: while the model named cannot reply,
// both show the default that replies instead, with its effort. The effort can be chosen only for a
// model that can think; for any other it is greyed, saying why. Both read alike, closed, hovered or
// open, and show a placeholder until the models are known.

import type { ModelSummary } from "@/shared/models.ts";
import type { ThreadDefaults } from "@/shared/threads/detail.ts";
import type { Effort } from "@/shared/threads/thread.ts";
import { WithTooltip } from "@/web/components/with-tooltip";
import { modelName } from "@/web/models/default-fields";
import { EFFORT_LABELS, EffortPicker } from "@/web/models/effort-picker";
import { fallbackReason, ModelPicker, useMissingModel } from "@/web/models/model-picker";

// The two triggers' text, alike whatever they show; they narrow before what follows them in the row.
const TRIGGER =
  "min-w-16 shrink font-medium text-muted-foreground data-placeholder:text-muted-foreground hover:text-foreground hover:data-placeholder:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground aria-expanded:data-placeholder:text-foreground";

export function ThreadPickers({
  models,
  loading,
  model,
  effort,
  defaults,
  used,
  onModel,
  onEffort,
  open,
  onOpenChange,
}: {
  models: ModelSummary[];
  // The models are still being read.
  loading?: boolean;
  // Null follows the defaults.
  model: string | null;
  effort: Effort | null;
  defaults: ThreadDefaults | undefined;
  // The model that replies while the one named is turned off or gone, by name, with its effort;
  // none when none can.
  used?: { ref: string; name: string; effort: Effort | null } | null;
  onModel: (ref: string | null) => void;
  onEffort: (effort: Effort | null) => void;
  // Opens and closes the model list from outside, when given.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  // The default names the model it resolves to: the space's while it can reply, else the org's.
  const defaultRef = defaults?.used?.ref ?? defaults?.model ?? null;
  const defaultModel = defaults?.used?.name ?? modelName(models, defaults?.model ?? null);
  const missing = useMissingModel(models, model ?? defaultRef, loading);
  // The effort the thread takes without its own: with its own model, the default effort; following
  // the defaults, the effort of the default that replies; and the stand-in's while it falls back.
  const inherited = missing
    ? used?.effort
    : model
      ? defaults?.effort
      : defaults?.used
        ? defaults.used.effort
        : defaults?.effort;
  const defaultEffort = EFFORT_LABELS[inherited ?? "medium"];
  // Whether the model that replies can think, so its effort can be chosen.
  const replying = used?.ref ?? (missing ? null : (model ?? defaultRef));
  const thinks = !!models.find((m) => m.ref === replying)?.reasoning;
  const effortPicker = (
    <EffortPicker
      variant="compact"
      // A thread's own effort goes with its own model, and gives way with it.
      value={missing && used ? null : effort}
      onChange={onEffort}
      defaultLabel={`Default · ${defaultEffort}`}
      disabled={!thinks}
      loading={loading}
      className={TRIGGER}
    />
  );
  return (
    <>
      <ModelPicker
        models={models}
        value={model}
        onChange={onModel}
        {...(open !== undefined && { open })}
        {...(onOpenChange && { onOpenChange })}
        placeholder={defaultModel ? `Default · ${defaultModel}` : "Model"}
        variant="compact"
        loading={loading}
        className={TRIGGER}
        {...(missing &&
          used && {
            fallback: {
              label: `Default · ${used.name}`,
              reason: fallbackReason(missing, "thread"),
            },
          })}
        {...(defaultModel && {
          inherit: {
            label: `Default · ${defaultModel}`,
            ref: defaultRef,
            active: !model,
            onSelect: () => onModel(null),
          },
        })}
      />
      {thinks || loading ? (
        effortPicker
      ) : (
        <WithTooltip label="This model doesn't think">
          {/* A disabled control takes no pointer, so its wrapper holds the tooltip. */}
          <span className="inline-flex min-w-16 shrink" tabIndex={0}>
            {effortPicker}
          </span>
        </WithTooltip>
      )}
    </>
  );
}
