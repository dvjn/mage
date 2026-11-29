// The typed API client; every call names the tab's org, one that gets no answer takes the app
// offline, a write offline says so, and an answer that the session is gone is passed on. The org is named by the fetch rather than by the client's
// headers option, which the client awaits: so each call's request starts in the same tick, and a
// traced action is its request's parent.

import { hc } from "hono/client";

import type { Api } from "@/server/app/app.ts";
import type { FileSummary } from "@/shared/files.ts";
import { errorOf } from "@/web/api/api-errors";
import { followServer, writesSayOffline } from "@/web/lib/online";
import { orgFetch, tabOrg } from "@/web/lib/org-tab";

let sessionLost = () => {};

// Called when the server answers a call that nobody is signed in, so the session is asked about.
export function onSessionLost(handler: () => void) {
  sessionLost = handler;
}

function noticeSessionLost(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await fetcher(input, init);
    if (res.status === 401) sessionLost();
    return res;
  };
}

const apiFetch = writesSayOffline(noticeSessionLost(followServer(orgFetch as typeof fetch)));

export const apiClient = hc<Api>("/api", { fetch: apiFetch });

// Uploads a file's bytes as they are, to be sent with a message; throws what the server refused.
export async function uploadFile(blob: Blob, name?: string): Promise<FileSummary> {
  const query = name ? `?name=${encodeURIComponent(name)}` : "";
  const res = await apiFetch(`/api/v1/files${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: blob,
  });
  if (!res.ok) throw new Error(await errorOf(res));
  return (await res.json()) as FileSummary;
}

// Where a file a thread holds is read from, naming the tab's org, as an image's source does not
// send headers.
export function fileUrl(threadId: string, fileId: string, { download = false } = {}) {
  const org = tabOrg();
  const query = new URLSearchParams({ ...(org && { org }), ...(download && { download: "" }) });
  const search = query.size > 0 ? `?${query.toString()}` : "";
  return `/api/v1/threads/${threadId}/files/${fileId}${search}`;
}
