import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { type ApiEnv, signedIn } from "@/server/http.ts";
import { MAX_FILE_BYTES } from "@/shared/files.ts";

import type { Files } from "./service.ts";

// Without files, none of these routes are there.
export function fileRoutes(files: Pick<Files, "upload" | "read"> | undefined) {
  const routes = new Hono<ApiEnv>();
  if (!files) return routes;
  return routes
    .post(
      "/v1/files",
      bodyLimit({
        maxSize: MAX_FILE_BYTES,
        onError: (c) => c.json({ error: "The file is too large" }, 413),
      }),
      async (c) => {
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        const name = c.req.query("name");
        return c.json(await files.upload(signedIn(c.var.principal), bytes, name), 200);
      },
    )
    .get("/v1/threads/:id/files/:fileId", async (c) => {
      const file = await files.read(
        signedIn(c.var.principal),
        c.req.param("id"),
        c.req.param("fileId"),
      );
      // The kind was read from the bytes and is only ever an image, so the browser never takes the
      // file for a page.
      return c.body(file.bytes, 200, {
        "Content-Type": file.mediaType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=31536000, immutable",
        "Content-Disposition": "inline",
      });
    });
}
