// Files as people upload them, for the tests of what posts and reads them.

import { expect } from "vite-plus/test";

import type { Workspace } from "./workspace.ts";

// The smallest PNG: a 1×1 transparent pixel.
export const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export async function upload(
  workspace: Workspace,
  cookie: string,
  bytes: Uint8Array<ArrayBuffer>,
  name?: string,
) {
  const query = name ? `?name=${encodeURIComponent(name)}` : "";
  return workspace.app.request(`/api/v1/files${query}`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/octet-stream" },
    body: bytes,
  });
}

export async function uploaded(workspace: Workspace, cookie: string, name = "pixel.png") {
  const res = await upload(workspace, cookie, PNG, name);
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; mediaType: string; name?: string; size: number };
}
