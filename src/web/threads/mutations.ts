// Changes to threads: starting one, posting to it and changing or withdrawing a waiting message,
// stopping and retrying its runs, deciding on and answering its tool calls, its model and effort,
// following it, and renaming, moving to another space, and deleting it. What they change in the
// thread's rows arrives with its live stream; a failure that only an action of the moment can show
// goes to a toast. Starting a thread, posting, retrying, deciding and answering are traced while
// tracing is on.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import type { AskAnswers } from "@/shared/ask.ts";
import { activityListSchema, type TrayKind } from "@/shared/jobs.ts";
import type { CommandInput } from "@/shared/threads/commands.ts";
import type { TaskChangeInput } from "@/shared/tasks.ts";
import type { Delivery, ToolScope } from "@/shared/threads/events.ts";
import { type Effort, threadSchema } from "@/shared/threads/thread.ts";
import { apiClient } from "@/web/api/api-client";
import { errorOf } from "@/web/api/api-errors";
import { traced } from "@/web/lib/tracing";
import { useToast } from "@/web/shell/toaster";
import { activityQuery, spaceThreadsQuery, tasksQuery, threadQuery } from "@/web/threads/queries";

// Makes a thread in the space with its first message, and opens it.
export function useCreateThread(spaceId: string) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: ({
      text,
      model,
      effort,
      command,
      files,
    }: {
      text: string;
      model?: string | null;
      effort?: Effort | null;
      command?: CommandInput;
      files?: string[];
    }) =>
      traced(
        "start thread",
        null,
        async () => {
          const res = await apiClient.v1.spaces[":id"].threads.$post({
            param: { id: spaceId },
            json: {
              ...(text && { text }),
              ...(model && { model }),
              ...(effort && { effort }),
              ...(command && { command }),
              ...(files?.length && { files }),
            },
          });
          if (!res.ok) throw new Error(await errorOf(res));
          return threadSchema.parse(await res.json());
        },
        (thread) => thread.id,
      ),
    onSuccess: async (thread) => {
      await queryClient.invalidateQueries({ queryKey: spaceThreadsQuery(spaceId).queryKey });
      await navigate({ to: "/t/$threadId", params: { threadId: thread.id }, replace: true });
    },
  });
}

export function usePostMessage(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      text,
      mode,
      command,
      files,
    }: {
      text: string;
      mode: Delivery;
      command?: CommandInput;
      files?: string[];
    }) =>
      traced("send message", threadId, async () => {
        const res = await apiClient.v1.threads[":id"].messages.$post({
          param: { id: threadId },
          json: { text, mode, ...(command && { command }), ...(files?.length && { files }) },
        });
        if (!res.ok) throw new Error(await errorOf(res));
      }),
    // Read again too, for when the live stream is reconnecting.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: threadQuery(threadId).queryKey }),
  });
}

// Changes or withdraws a message still waiting its turn.
export function useWaitingMessage(threadId: string, messageId: string) {
  return useMutation({
    mutationFn: async (change: { text?: string; mode?: "steer" | "queue" } | null) => {
      const param = { id: threadId, messageId };
      const res = change
        ? await apiClient.v1.threads[":id"].messages[":messageId"].$patch({ param, json: change })
        : await apiClient.v1.threads[":id"].messages[":messageId"].$delete({ param });
      if (!res.ok) throw new Error(await errorOf(res));
    },
  });
}

export function useStopRun(threadId: string) {
  const toast = useToast();
  return useMutation({
    mutationFn: async () => {
      const res = await apiClient.v1.threads[":id"].stop.$post({ param: { id: threadId } });
      // A run that ended meanwhile has nothing to stop.
      if (!res.ok && (res.status as number) !== 409) throw new Error(await errorOf(res));
    },
    onError: (failed) => toast(failed.message),
  });
}

// Brings a retired subagent back; its thread and its space's list are read again.
export function useUnarchiveSubagent(threadId: string, spaceId: string | undefined) {
  const toast = useToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await apiClient.v1.threads[":id"].unarchive.$post({ param: { id: threadId } });
      if (!res.ok) throw new Error(await errorOf(res));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: threadQuery(threadId).queryKey });
      if (spaceId) {
        void queryClient.invalidateQueries({ queryKey: spaceThreadsQuery(spaceId).queryKey });
      }
    },
    onError: (failed) => toast(failed.message),
  });
}

export function useRetryRun(threadId: string) {
  const toast = useToast();
  return useMutation({
    mutationFn: (runId: string) =>
      traced("retry", threadId, async () => {
        const res = await apiClient.v1.threads[":id"].retry.$post({
          param: { id: threadId },
          json: { runId },
        });
        if (!res.ok) throw new Error(await errorOf(res));
      }),
    onError: (failed) => toast(failed.message),
  });
}

// Approves or denies a tool call; the decision arrives with the thread's rows.
export function useToolDecision(threadId: string) {
  const toast = useToast();
  return useMutation({
    mutationFn: ({
      callId,
      allow,
      scope,
      subagentThreadId,
    }: {
      callId: string;
      allow: boolean;
      scope: ToolScope;
      // For a subagent's call decided from the thread that started it, the subagent's thread.
      subagentThreadId?: string;
    }) => {
      const id = subagentThreadId ?? threadId;
      return traced(allow ? "approve" : "deny", id, async () => {
        const res = await apiClient.v1.threads[":id"].tools[":callId"].decision.$post({
          param: { id, callId },
          json: { allow, scope },
        });
        if (!res.ok) throw new Error(await errorOf(res));
      });
    },
    onError: (failed) => toast(failed.message),
  });
}

// Moves a running tool call to the background; the move arrives with the thread's rows.
export function useMoveToBackground(threadId: string) {
  const toast = useToast();
  return useMutation({
    mutationFn: (callId: string) =>
      traced("move to background", threadId, async () => {
        const res = await apiClient.v1.threads[":id"].tools[":callId"].background.$post({
          param: { id: threadId, callId },
        });
        if (!res.ok) throw new Error(await errorOf(res));
      }),
    onError: (failed) => toast(failed.message),
  });
}

// Notes that the reader has seen a kind of the thread's background work, so what ended leaves it.
export function useSeenActivity(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (kind: TrayKind) => {
      const res = await apiClient.v1.threads[":id"].activity.seen.$post({
        param: { id: threadId },
        json: { kind },
      });
      if (!res.ok) throw new Error(await errorOf(res));
      return activityListSchema.parse(await res.json());
    },
    onSuccess: (list) => queryClient.setQueryData(activityQuery(threadId).queryKey, list),
  });
}

// Stops a call that runs in the background; where it stands arrives with the thread's rows.
export function useCancelJob(threadId: string) {
  const toast = useToast();
  return useMutation({
    mutationFn: (callId: string) =>
      traced("cancel background call", threadId, async () => {
        const res = await apiClient.v1.threads[":id"].tools[":callId"].cancel.$post({
          param: { id: threadId, callId },
        });
        if (!res.ok) throw new Error(await errorOf(res));
      }),
    onError: (failed) => toast(failed.message),
  });
}

// Answers the questions a call asks, or skips them; the answer arrives with the thread's rows.
export function useToolAnswer(threadId: string) {
  const toast = useToast();
  return useMutation({
    mutationFn: ({
      callId,
      answers,
      subagentThreadId,
    }: {
      callId: string;
      answers: AskAnswers | null;
      // For a subagent's questions answered from the thread that started it, the subagent's thread.
      subagentThreadId?: string;
    }) => {
      const id = subagentThreadId ?? threadId;
      return traced("answer question", id, async () => {
        const res = await apiClient.v1.threads[":id"].tools[":callId"].answer.$post({
          param: { id, callId },
          json: { answers },
        });
        if (!res.ok) throw new Error(await errorOf(res));
      });
    },
    onError: (failed) => toast(failed.message),
  });
}

// The thread's model or reasoning effort; whether the model it now names can reply is the
// server's to say, so the thread is read again.
export function useThreadModel(threadId: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async (json: { model: string | null } | { effort: Effort | null }) => {
      const res = await apiClient.v1.threads[":id"].$patch({ param: { id: threadId }, json });
      if (!res.ok) throw new Error(await errorOf(res));
      return threadSchema.parse(await res.json());
    },
    onSuccess: async (updated) => {
      queryClient.setQueryData(threadQuery(threadId).queryKey, (current) =>
        current ? { ...current, thread: updated } : current,
      );
      await queryClient.invalidateQueries({ queryKey: threadQuery(threadId).queryKey });
    },
    onError: (failed) => toast(failed.message),
  });
}

// Moves a thread to another space.
export function useMoveThreadToSpace(thread: { id: string; spaceId: string }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (spaceId: string) => {
      const res = await apiClient.v1.threads[":id"].move.$post({
        param: { id: thread.id },
        json: { spaceId },
      });
      if (!res.ok) throw new Error(await errorOf(res));
    },
    onSuccess: (_, spaceId) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: threadQuery(thread.id).queryKey }),
        queryClient.invalidateQueries({ queryKey: ["spaces", thread.spaceId] }),
        queryClient.invalidateQueries({ queryKey: ["spaces", spaceId] }),
      ]),
  });
}

// Follows the thread or stops following it. The open thread's menu says so at once; the lists hear
// it from the feed.
export function useFollowThread() {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ id, following }: { id: string; following: boolean }) => {
      const res = await apiClient.v1.threads[":id"].follow.$put({
        param: { id },
        json: { following },
      });
      if (!res.ok) throw new Error(await errorOf(res));
    },
    onSuccess: (_, { id, following }) =>
      queryClient.setQueryData(threadQuery(id).queryKey, (current) =>
        current ? { ...current, following } : current,
      ),
    onError: (failed) => toast(failed.message),
  });
}

export function useRenameThread(spaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) => {
      const res = await apiClient.v1.threads[":id"].$patch({ param: { id }, json: { title } });
      if (!res.ok) throw new Error(await errorOf(res));
    },
    onSuccess: async (_, { id }) => {
      await queryClient.invalidateQueries({ queryKey: ["spaces", spaceId] });
      await queryClient.invalidateQueries({ queryKey: threadQuery(id).queryKey });
    },
  });
}

// Deletes a thread; `leave` first takes the person away from it when it is open.
export function useDeleteThread(spaceId: string, leave: (threadId: string) => Promise<void>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await apiClient.v1.threads[":id"].$delete({ param: { id } });
      if (!res.ok) throw new Error(await errorOf(res));
    },
    onSuccess: async (_, id) => {
      await leave(id);
      queryClient.removeQueries({ queryKey: threadQuery(id).queryKey });
      await queryClient.invalidateQueries({ queryKey: ["spaces", spaceId] });
    },
  });
}

// Adds, changes, removes and archives tasks in the thread's list. The list arrives with the live stream; a
// failure goes to a toast.
export function useTaskActions(threadId: string) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const run = useMutation({
    mutationFn: async (work: () => Promise<Response>) => {
      const res = await work();
      if (!res.ok) throw new Error(await errorOf(res));
    },
    // Read again too, for when the live stream is reconnecting.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tasksQuery(threadId).queryKey }),
    onError: (failed) => toast(failed.message),
  });
  const param = { id: threadId };
  return {
    add: (title: string) =>
      run.mutateAsync(() => apiClient.v1.threads[":id"].tasks.$post({ param, json: { title } })),
    change: (taskId: string, json: TaskChangeInput) =>
      run.mutate(() =>
        apiClient.v1.threads[":id"].tasks[":taskId"].$patch({ param: { ...param, taskId }, json }),
      ),
    remove: (taskId: string) =>
      run.mutate(() =>
        apiClient.v1.threads[":id"].tasks[":taskId"].$delete({ param: { ...param, taskId } }),
      ),
    archiveDone: () =>
      run.mutate(() => apiClient.v1.threads[":id"].tasks["archive-done"].$post({ param })),
  };
}

// Pauses, resumes and deletes a timer or schedule, and a webhook, and sets a webhook's signing
// secret and delivery header; where each stands arrives with the thread's rows.
export function useScheduleAndWebhookActions(threadId: string) {
  const toast = useToast();
  const mutationFn = async (work: () => Promise<Response>) => {
    const res = await work();
    if (!res.ok) throw new Error(await errorOf(res));
  };
  const run = useMutation({ mutationFn, onError: (failed) => toast(failed.message) });
  // A change asked in a dialog, whose refusal the dialog shows rather than a toast.
  const asked = useMutation({ mutationFn });
  const schedule = (scheduleId: string) => ({ param: { id: threadId, scheduleId } });
  const webhook = (webhookId: string) => ({ param: { id: threadId, webhookId } });
  const schedules = apiClient.v1.threads[":id"].schedules[":scheduleId"];
  const webhooks = apiClient.v1.threads[":id"].webhooks[":webhookId"];
  return {
    pending: run.isPending || asked.isPending,
    schedule: {
      pause: (id: string) => run.mutateAsync(() => schedules.pause.$post(schedule(id))),
      resume: (id: string) => run.mutateAsync(() => schedules.resume.$post(schedule(id))),
      remove: (id: string) => run.mutateAsync(() => schedules.$delete(schedule(id))),
    },
    webhook: {
      pause: (id: string) => run.mutateAsync(() => webhooks.pause.$post(webhook(id))),
      resume: (id: string) => run.mutateAsync(() => webhooks.resume.$post(webhook(id))),
      remove: (id: string) => run.mutateAsync(() => webhooks.$delete(webhook(id))),
      // These two reject with the server's refusal, for the dialog they were set in to show.
      secret: (id: string, secret: string | null) =>
        asked.mutateAsync(() => webhooks.secret.$put({ ...webhook(id), json: { secret } })),
      deliveryHeader: (id: string, header: string | null) =>
        asked.mutateAsync(() =>
          webhooks["delivery-header"].$put({ ...webhook(id), json: { header } }),
        ),
    },
  };
}
