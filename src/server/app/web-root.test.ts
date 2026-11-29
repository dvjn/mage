import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Tasks } from "@/server/runtime/tasks/tasks.ts";
import type { Schedules } from "@/server/admission/schedules/index.ts";
import type { Webhooks } from "@/server/admission/webhooks/index.ts";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import type { ToolPolicies } from "@/server/policy/rules/index.ts";
import type { ToolDecisions } from "@/server/capabilities/tools/registry.ts";
import type { Guests } from "@/server/tenancy/guests/service.ts";
import type { Instructions } from "@/server/capabilities/instructions/service.ts";
import { createLogger } from "@/server/platform/kernel/logger.ts";
import type { Environments } from "@/server/capabilities/environments/service.ts";
import type { McpServers } from "@/server/capabilities/mcp/service.ts";
import type { Connections } from "@/server/capabilities/models/connections.ts";
import type { Models } from "@/server/capabilities/models/service.ts";
import type { Groups } from "@/server/tenancy/orgs/groups.ts";
import type { Orgs } from "@/server/tenancy/orgs/service.ts";
import type { Memory } from "@/server/capabilities/memory/memory.ts";
import type { Skills } from "@/server/capabilities/skills/service.ts";
import type { Artifacts } from "@/server/views/artifacts/service.ts";
import type { Spaces } from "@/server/tenancy/spaces/service.ts";
import type { Threads } from "@/server/admission/threads/index.ts";

import { createApp } from "./app.ts";

const webRoot = mkdtempSync(path.join(tmpdir(), "mage-web-"));
mkdirSync(path.join(webRoot, "assets"));
writeFileSync(path.join(webRoot, "index.html"), "<!doctype html><title>Mage</title>");
writeFileSync(path.join(webRoot, "assets/app.js"), "export {};");
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const app = createApp({
  handleAuth: () => Promise.resolve(new Response(null, { status: 404 })),
  identity: {
    resolve: () => Promise.resolve(null),
    profile: () => Promise.reject(new Error("signed out")),
  },
  connections: {} as Connections,
  models: {} as Models,
  spaces: {} as Spaces,
  threads: {} as Threads,
  guests: {} as Guests,
  orgs: {} as Orgs,
  groups: {} as Groups,
  tools: {} as ToolDecisions,
  toolPolicies: {} as ToolPolicies,
  mcp: {} as McpServers,
  environments: {} as Environments,
  instructions: {} as Instructions,
  skills: {} as Skills,
  memory: {} as Memory,
  artifacts: {} as Artifacts,
  logger: createLogger({ write() {} }),
  signInOptions: { oidc: null },
  tasks: {} as Tasks,
  schedules: {} as Schedules,
  webhooks: {} as Webhooks,
  pingDatabase: () => Promise.resolve(true),
  webRoot,
});

describe("web client", () => {
  it("serves index.html for a client route", async () => {
    const res = await app.request("/login");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>Mage</title>");
  });

  it("serves an existing asset", async () => {
    const res = await app.request("/assets/app.js");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("export {};");
  });

  it("does not answer a missing asset with index.html", async () => {
    const res = await app.request("/assets/missing.js");
    expect(res.status).toBe(404);
  });
});
