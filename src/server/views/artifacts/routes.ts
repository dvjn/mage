// Artifact routes on the app's origin: listing the ones a person can open and a thread's, reading one, getting a link to
// view it, changing its sharing, sharing it with a thread's guests and with people, deleting it, following its changes, and the settings on making them public.

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import { type ApiEnv, checkedBody, queryOf, signedIn } from "@/server/platform/http.ts";
import type { Logger } from "@/server/platform/kernel/logger.ts";
import {
  artifactCandidateQuerySchema,
  artifactListQuerySchema,
  artifactGuestShareSchema,
  artifactPersonChangeSchema,
  artifactSettingsChangeSchema,
  artifactSharingChangeSchema,
  artifactViewRequestSchema,
} from "@/shared/artifacts.ts";

import type { Artifacts } from "./service.ts";

const listQuery = queryOf(artifactListQuerySchema);
const viewRequest = checkedBody(artifactViewRequestSchema);
const sharingChange = checkedBody(artifactSharingChangeSchema);
const personChange = checkedBody(artifactPersonChangeSchema);
const guestShare = checkedBody(artifactGuestShareSchema);
const candidateQuery = queryOf(artifactCandidateQuerySchema);
const settingsChange = checkedBody(artifactSettingsChangeSchema);

// How often a stream checks the viewer may still view the artifact, and keeps the connection open.
const HEARTBEAT_MS = 15_000;

export function artifactRoutes(options: {
  artifacts: Artifacts;
  heartbeatMs?: number;
  shutdown?: AbortSignal;
  logger?: Logger;
}) {
  const { artifacts } = options;
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  return new Hono<ApiEnv>()
    .get("/v1/threads/:id/artifacts", async (c) => {
      return c.json(await artifacts.inThread(signedIn(c.var.principal), c.req.param("id")), 200);
    })
    .get("/v1/artifacts", listQuery, async (c) => {
      return c.json(await artifacts.list(signedIn(c.var.principal), c.req.valid("query")), 200);
    })
    .get("/v1/artifacts/:id", async (c) => {
      return c.json(await artifacts.detail(signedIn(c.var.principal), c.req.param("id")), 200);
    })
    .delete("/v1/artifacts/:id", async (c) => {
      await artifacts.delete(signedIn(c.var.principal), c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/v1/artifacts/:id/view", viewRequest, async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(await artifacts.view(principal, c.req.param("id"), c.req.valid("json")), 200);
    })
    .put("/v1/artifacts/:id/sharing", sharingChange, async (c) => {
      const principal = signedIn(c.var.principal);
      const { sharing, orgRole } = c.req.valid("json");
      return c.json(
        await artifacts.setSharing(principal, c.req.param("id"), sharing, orgRole),
        200,
      );
    })
    .put("/v1/artifacts/:id/guests", guestShare, async (c) => {
      const principal = signedIn(c.var.principal);
      const { threadId, shared } = c.req.valid("json");
      return c.json(
        await artifacts.setGuestShare(principal, c.req.param("id"), threadId, shared),
        200,
      );
    })
    .get("/v1/artifacts/:id/people", candidateQuery, async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(
        await artifacts.candidates(principal, c.req.param("id"), c.req.valid("query").q),
        200,
      );
    })
    .put("/v1/artifacts/:id/people/:userId", personChange, async (c) => {
      const principal = signedIn(c.var.principal);
      const { role } = c.req.valid("json");
      return c.json(
        await artifacts.setPersonShare(
          principal,
          c.req.param("id"),
          c.req.param("userId"),
          true,
          role,
        ),
        200,
      );
    })
    .delete("/v1/artifacts/:id/people/:userId", async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(
        await artifacts.setPersonShare(principal, c.req.param("id"), c.req.param("userId"), false),
        200,
      );
    })
    .put("/v1/artifacts/:id/groups/:groupId", personChange, async (c) => {
      const principal = signedIn(c.var.principal);
      const { role } = c.req.valid("json");
      return c.json(
        await artifacts.setGroupShare(
          principal,
          c.req.param("id"),
          c.req.param("groupId"),
          true,
          role,
        ),
        200,
      );
    })
    .delete("/v1/artifacts/:id/groups/:groupId", async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(
        await artifacts.setGroupShare(principal, c.req.param("id"), c.req.param("groupId"), false),
        200,
      );
    })
    .get("/v1/artifacts/:id/events", async (c) => {
      const principal = signedIn(c.var.principal);
      const id = c.req.param("id");
      // Answers 404 before the stream starts.
      await artifacts.detail(principal, id);
      return streamSSE(c, async (stream) => {
        let writing = Promise.resolve();
        // A read that failed closes the stream untold, so the browser connects again. A write to a
        // reader gone, or a stop as the server shuts down, is no failure.
        const failed = (err: unknown) => {
          if (!stream.aborted && !options.shutdown?.aborted) {
            options.logger?.error({ err, artifactId: id }, "artifact event stream read failed");
          }
          stream.abort();
        };
        const followed = await artifacts.follow(
          principal,
          id,
          (event) => {
            writing = writing.then(() =>
              stream.writeSSE({ event: event.type, data: JSON.stringify(event) }),
            );
          },
          failed,
        );
        stream.onAbort(followed.stop);
        try {
          while (!stream.aborted && !options.shutdown?.aborted) {
            await new Promise((resolve) => setTimeout(resolve, heartbeatMs));
            if (stream.aborted || options.shutdown?.aborted) break;
            // Whoever may no longer view it is told so, and the stream ends.
            if (!(await artifacts.viewable(principal, id))) {
              await writing;
              await stream.writeSSE({ event: "access-ended", data: "{}" });
              break;
            }
            // Read again without a hint, as a hint may be lost.
            await followed.recheck();
            if (stream.aborted) break;
            writing = writing.then(() => stream.write(": heartbeat\n\n").then(() => {}));
            await writing;
          }
        } catch (err) {
          failed(err);
        }
        followed.stop();
      });
    })
    .get("/v1/org/artifacts/settings", async (c) => {
      return c.json(await artifacts.orgSettings(signedIn(c.var.principal)), 200);
    })
    .put("/v1/org/artifacts/settings", settingsChange, async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(
        await artifacts.setOrgSettings(principal, c.req.valid("json").publicAllowed),
        200,
      );
    })
    .get("/v1/spaces/:id/artifacts/settings", async (c) => {
      return c.json(
        await artifacts.spaceSettings(signedIn(c.var.principal), c.req.param("id")),
        200,
      );
    })
    .put("/v1/spaces/:id/artifacts/settings", settingsChange, async (c) => {
      const principal = signedIn(c.var.principal);
      const { publicAllowed } = c.req.valid("json");
      return c.json(
        await artifacts.setSpaceSettings(principal, c.req.param("id"), publicAllowed),
        200,
      );
    });
}
