import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { type ApiEnv, signedIn } from "@/server/platform/http.ts";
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
      // file for a page; opened on its own, the sandbox still keeps it from running anything on the
      // app's origin. Asked to download, it is saved under its own name.
      return c.body(file.bytes, 200, {
        "Content-Type": file.mediaType,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "private, max-age=31536000, immutable",
        "Content-Disposition":
          c.req.query("download") === undefined ? "inline" : attachment(file.name, file.mediaType),
      });
    });
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

// Saves the file under its name, or `image.<ext>` by its kind when it has none: plain ASCII for
// every browser, and the name as given for those that read `filename*`.
export function attachment(name: string | null, mediaType: string) {
  // oxlint-disable-next-line no-control-regex
  const cleaned = (name ?? "").replace(/["\\/\u0000-\u001f\u007f]/g, "").trim();
  const named = cleaned || `image.${EXTENSIONS[mediaType] ?? "png"}`;
  const ascii = named.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded(named)}`;
}

// The name as `filename*` takes it, which also leaves out the few characters `encodeURIComponent`
// keeps.
function encoded(name: string) {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
