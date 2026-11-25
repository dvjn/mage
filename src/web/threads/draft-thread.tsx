// A new thread before its first message: the composer, ready to write in, with the model and
// effort pickers on the space's defaults, then its org's, which can be changed before sending;
// sending makes the thread with them and opens it, as a command when the message is one the space
// has. Nothing is made until then.
// Someone the server does not let start threads there is sent to the space instead.

import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Navigate } from "@tanstack/react-router";
import { cn } from "cn";
import { useEffect, useState } from "react";

import type { CommandInput } from "@/shared/threads/commands.ts";
import type { Delivery } from "@/shared/threads/events.ts";
import { type ModelPair, replyCandidates } from "@/shared/models.ts";
import type { Effort } from "@/shared/threads/thread.ts";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
} from "@/web/components/ai-elements/conversation";
import { FieldError } from "@/web/components/ui/field";
import { defaultEffortQuery, defaultModelQuery, modelsQuery } from "@/web/models/queries";
import { ThreadPickers } from "@/web/models/thread-pickers";
import { PageHeader, pageWidth } from "@/web/shell/page-header";
import { rememberSpace } from "@/web/spaces/last-space";
import { spacesQuery } from "@/web/spaces/queries";
import { useCreateThread } from "@/web/threads/mutations";
import { spaceCommandsQuery } from "@/web/threads/queries";
import { Composer } from "@/web/threads/thread-composer";

const draftRoute = getRouteApi("/_app/s/$spaceId/new");

// Writing a new thread's first message, on the model and effort picked beside it or the space's
// defaults; sending makes the thread and opens it.
export function NewThreadComposer({ spaceId }: { spaceId: string }) {
  const spaces = useQuery(spacesQuery);
  const models = useQuery(modelsQuery);
  const orgModel = useQuery(defaultModelQuery);
  const orgEffort = useQuery(defaultEffortQuery);
  // Null follows the defaults.
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<Effort | null>(null);
  const commands = useQuery(spaceCommandsQuery(spaceId));
  const create = useCreateThread(spaceId);
  const space = spaces.data?.find((s) => s.id === spaceId);
  const list = models.data?.models ?? [];
  // The first model, with its effort, that can reply for a thread with `own`, as the server
  // decides it from the same list.
  const replying = (own: ModelPair) => {
    const candidates = replyCandidates(
      own,
      { model: space?.defaultModel ?? null, effort: space?.defaultEffort ?? null },
      { model: orgModel.data?.ref ?? null, effort: orgEffort.data?.effort ?? null },
    );
    for (const { ref, effort } of candidates) {
      const found = list.find((m) => m.ref === ref);
      if (found) return { ref: found.ref, name: found.name, effort };
    }
    return null;
  };
  const defaults = space && {
    model: space.defaultModel ?? orgModel.data?.ref ?? null,
    effort: space.defaultEffort ?? orgEffort.data?.effort ?? null,
    used: replying({ model: null, effort: null }),
  };
  // What replies while the model named is turned off or gone: the space's default, then the org's.
  const used = replying({ model, effort });
  // Whether it takes images: the model picked, or as the server says of the space's defaults; with
  // none that can reply, the server decides as the thread is started.
  const images = model
    ? !used || !!list.find((m) => m.ref === used.ref)?.images
    : (space?.replyImages ?? true);

  async function send(text: string, _mode: Delivery, command?: CommandInput, files?: string[]) {
    if (!text.trim() && !files?.length) return;
    await create.mutateAsync({ text, model, effort, ...(command && { command }), files });
  }

  return (
    <div className="flex flex-col gap-2">
      <FieldError>{create.error?.message}</FieldError>
      <Composer
        running={false}
        sending={create.isPending}
        stopping={false}
        onSend={send}
        onStop={() => {}}
        canAttach={!!space?.attach && images}
        {...(space?.attach && !images && { attachOff: "model" as const })}
        commands={commands.data}
        onConnected={() => commands.refetch()}
        tools={
          <ThreadPickers
            models={models.data?.models ?? []}
            loading={models.isPending}
            model={model}
            effort={effort}
            defaults={defaults}
            used={used}
            onModel={setModel}
            onEffort={setEffort}
          />
        }
      />
    </div>
  );
}

export function DraftThread() {
  const { spaceId } = draftRoute.useParams();
  const spaces = useQuery(spacesQuery);
  const space = spaces.data?.find((s) => s.id === spaceId);
  const barred = !!space && !space.post;

  useEffect(() => rememberSpace(spaceId), [spaceId]);
  // Ready to write in, as each new draft opens.
  useEffect(() => {
    document.querySelector<HTMLTextAreaElement>("textarea[aria-label=Message]")?.focus();
  }, [spaceId]);

  if (barred) return <Navigate to="/s/$spaceId" params={{ spaceId }} replace />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        crumbs={[
          ...(space
            ? [{ label: space.name, link: { to: "/s/$spaceId" as const, params: { spaceId } } }]
            : []),
          { label: "New thread" },
        ]}
      />
      <Conversation aria-label="Events" className="min-h-0">
        <ConversationContent className={cn(pageWidth, "gap-4")}>
          <ConversationEmptyState
            title="New thread"
            description="Write the first message below; the thread starts when you send it."
          />
        </ConversationContent>
      </Conversation>
      <div className={cn(pageWidth, "p-4 pt-0")}>
        <NewThreadComposer spaceId={spaceId} />
      </div>
    </div>
  );
}
