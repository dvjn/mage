// An agent's reply under its turn's Agent header, which names the model that wrote it: what the
// model thought first, folded away once it answers, then its Markdown with any layouts it wrote
// drawn in place, and the images it gave back; a reply that was cut short says so. Once written,
// what can be done from it shows from its action bar, with versions and existing side questions
// below.

import type { AgentRow } from "@/shared/threads/rows.ts";
import { MessageResponse } from "@/web/components/ai-elements/message";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/web/components/ai-elements/reasoning";
import { RichReply } from "@/web/replies/rich-reply";
import { useThreadAgent, caret } from "@/web/threads/transcript/agent";
import { ThreadFiles } from "@/web/threads/transcript/message-files";
import { TranscriptRowFrame } from "@/web/threads/transcript/row-frame";
import { RowToolbar, RowHistoryFooter } from "@/web/threads/transcript/row-history";

const ENDINGS: Partial<Record<AgentRow["status"], string>> = {
  interrupted: "Interrupted",
  failed: "Cut short",
};

// What the model thought, as a line the size of a tool call's that opens on it, folded away once
// the model answers.
export function ReplyReasoning({ row }: { row: AgentRow }) {
  return (
    <Reasoning
      isStreaming={row.status === "streaming" && !row.text}
      duration={row.thoughtMs === null ? undefined : Math.max(1, Math.ceil(row.thoughtMs / 1000))}
    >
      <ReasoningTrigger className="gap-1.5 py-0.5 text-xs [&>svg]:size-3.5" />
      <ReasoningContent className="mt-1">{row.reasoning}</ReasoningContent>
    </Reasoning>
  );
}

export function AgentReply({
  row,
  continued,
  endsTurn,
}: {
  row: AgentRow;
  continued: boolean;
  endsTurn: boolean;
}) {
  const ending = ENDINGS[row.status];
  const streaming = row.status === "streaming";
  // Only the reply that ends its turn shows the actions; a turn that ends on a tool call shows
  // them after it.
  const showActions = endsTurn;
  const { self } = useThreadAgent();
  return (
    <TranscriptRowFrame
      rowId={row.id}
      author={self.name}
      at={row.startedAt}
      label={`Message from ${self.name}`}
      continued={continued}
      note={ending && <span>{ending}</span>}
      actions={showActions && <RowToolbar rowId={row.id} text={row.text} can={row.can} />}
      footer={!streaming && <RowHistoryFooter rowId={row.id} versions={row.versions} />}
    >
      <div className="flex flex-col gap-2 text-sm" aria-busy={streaming}>
        {row.reasoning && <ReplyReasoning row={row} />}
        {!row.text ? (
          streaming && !row.reasoning && !row.files && caret
        ) : (
          <RichReply
            text={row.text}
            streaming={streaming}
            markdown={(text, last) => (
              <MessageResponse isAnimating={streaming && last} caret="block">
                {text}
              </MessageResponse>
            )}
          />
        )}
        {row.files && <ThreadFiles files={row.files} />}
      </div>
    </TranscriptRowFrame>
  );
}
