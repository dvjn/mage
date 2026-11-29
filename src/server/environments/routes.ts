import { Hono } from "hono";

import { type ApiEnv, checkedBody, signedIn } from "@/server/platform/http.ts";
import {
  draftPasswordSchema,
  hostChangesSchema,
  hostKeyAcceptSchema,
  hostPasswordSchema,
  hostRemovalSchema,
  newEnvironmentHostSchema,
} from "@/shared/environments.ts";

import type { Environments } from "./service.ts";

const newHost = checkedBody(newEnvironmentHostSchema);
const hostPassword = checkedBody(hostPasswordSchema);
const draftPassword = checkedBody(draftPasswordSchema);
const hostChanges = checkedBody(hostChangesSchema);
const hostKeyAccept = checkedBody(hostKeyAcceptSchema);
const hostRemoval = checkedBody(hostRemovalSchema);

export function environmentRoutes(options: { environments: Environments }) {
  const { environments } = options;
  return new Hono<ApiEnv>()
    .get("/v1/org/environment-hosts", async (c) => {
      return c.json(await environments.orgHosts(signedIn(c.var.principal)), 200);
    })
    .post("/v1/org/environment-hosts", newHost, async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(await environments.addToOrg(principal, c.req.valid("json")), 200);
    })
    .get("/v1/spaces/:id/environment-hosts", async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(await environments.spaceHosts(principal, c.req.param("id")), 200);
    })
    .post("/v1/spaces/:id/environment-hosts", newHost, async (c) => {
      const principal = signedIn(c.var.principal);
      const host = await environments.addToSpace(principal, c.req.param("id"), c.req.valid("json"));
      return c.json(host, 200);
    })
    .post("/v1/org/environment-host-drafts", async (c) => {
      return c.json(await environments.draftForOrg(signedIn(c.var.principal)), 200);
    })
    .post("/v1/spaces/:id/environment-host-drafts", async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(await environments.draftForSpace(principal, c.req.param("id")), 200);
    })
    .post("/v1/environment-host-drafts/:id/install-key", draftPassword, async (c) => {
      const principal = signedIn(c.var.principal);
      const id = c.req.param("id");
      return c.json(await environments.installDraftKey(principal, id, c.req.valid("json")), 200);
    })
    .patch("/v1/environment-hosts/:id", hostChanges, async (c) => {
      const principal = signedIn(c.var.principal);
      const id = c.req.param("id");
      return c.json(await environments.update(principal, id, c.req.valid("json")), 200);
    })
    .post("/v1/environment-hosts/:id/check", async (c) => {
      return c.json(await environments.check(signedIn(c.var.principal), c.req.param("id")), 200);
    })
    .post("/v1/environment-hosts/:id/install-key", hostPassword, async (c) => {
      const principal = signedIn(c.var.principal);
      const { password } = c.req.valid("json");
      return c.json(await environments.installKey(principal, c.req.param("id"), password), 200);
    })
    .post("/v1/environment-hosts/:id/accept-host-key", hostKeyAccept, async (c) => {
      const principal = signedIn(c.var.principal);
      const { fingerprint } = c.req.valid("json");
      const host = await environments.acceptHostKey(principal, c.req.param("id"), fingerprint);
      return c.json(host, 200);
    })
    .get("/v1/org/thread-workspaces", async (c) => {
      return c.json(await environments.orgWorkspaces(signedIn(c.var.principal)), 200);
    })
    .get("/v1/spaces/:id/thread-workspaces", async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(await environments.spaceWorkspaces(principal, c.req.param("id")), 200);
    })
    .post("/v1/thread-workspaces/:id/close", async (c) => {
      const principal = signedIn(c.var.principal);
      return c.json(await environments.closeWorkspace(principal, c.req.param("id")), 200);
    })
    .delete("/v1/environment-hosts/:id", hostRemoval, async (c) => {
      const principal = signedIn(c.var.principal);
      await environments.remove(principal, c.req.param("id"), c.req.valid("json"));
      return c.json({ ok: true }, 200);
    });
}
