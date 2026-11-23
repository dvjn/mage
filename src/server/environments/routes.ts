import { Hono } from "hono";

import { type ApiEnv, checkedBody, signedIn } from "@/server/http.ts";
import { newEnvironmentHostSchema } from "@/shared/environments.ts";

import type { Environments } from "./service.ts";

const newHost = checkedBody(newEnvironmentHostSchema);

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
    .post("/v1/environment-hosts/:id/check", async (c) => {
      return c.json(await environments.check(signedIn(c.var.principal), c.req.param("id")), 200);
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
    .delete("/v1/environment-hosts/:id", async (c) => {
      await environments.remove(signedIn(c.var.principal), c.req.param("id"));
      return c.json({ ok: true }, 200);
    });
}
