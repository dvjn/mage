// How a tool call is judged under its tool's rule, whoever makes it, a run, a job or a script:
// whether it runs now, on a standing approval, or waits; and, once approved, whether that approval
// still holds.

import type { Space } from "@/server/tenancy/spaces/index.ts";
import type { Thread, Word } from "@/server/journal/thread/index.ts";
import type {
  AnyToolSpec,
  CallView,
  Decision,
  People,
  SpaceTools,
  Tools,
  Vouch,
} from "@/server/capabilities/tools/index.ts";

// Whether a call of the tool with this input runs now, on a standing approval, or waits, with the
// words the model had read and the vouches its branch holds, and the risk the tool declares.
export async function judge(
  tools: Pick<Tools, "evaluate">,
  ask: {
    words: readonly Word[];
    vouches: readonly Vouch[];
    thread: Thread;
    space: Space;
    spec: AnyToolSpec;
    input: unknown;
    model: string | null;
    now?: SpaceTools;
    // The people read already for calls judged together.
    people?: People;
  },
): Promise<Decision> {
  const { thread, space, spec, input, model } = ask;
  return tools.evaluate(
    ask.words,
    ask.vouches,
    thread,
    space,
    spec.name,
    await spec.risk(input, { model, orgId: space.orgId }),
    input,
    ask.now,
    ask.people,
  );
}

// How an approved call runs while its approval holds, with its approver's own login where its
// tool uses one; null once the approval lapsed.
export async function approvedNow(
  tools: Pick<Tools, "riskOf" | "approvalHolds">,
  ask: {
    call: CallView & { decision: NonNullable<CallView["decision"]> };
    words: readonly Word[];
    thread: Thread;
    space: Space;
    spec: AnyToolSpec;
    input: unknown;
    model: string | null;
    now?: SpaceTools;
  },
): Promise<{ runAs: string | null; approvedBy: string } | null> {
  const { call, thread, space, spec, input, now } = ask;
  const risk = await tools.riskOf(space, spec, input, ask.model, now);
  if (!(await tools.approvalHolds(call, ask.words, thread, space, risk, now))) return null;
  const by = call.decision.by.userId;
  return { runAs: (await spec.connection?.(input, space)) ? by : null, approvedBy: by };
}
