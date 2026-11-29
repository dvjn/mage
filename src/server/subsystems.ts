// The server's subsystems by rank, as ARCHITECTURE.md describes them. A module imports from its own
// subsystem or a lower rank only. The lint boundaries in vite.config.ts and the architecture test
// both read this table, so a move changes the paths here and nothing else.
//
// Paths are relative to src/server: a folder, or a single file where a folder's files belong to
// different ranks. The longest path that holds a file names its subsystem. Data only: this file
// imports nothing, so the config can load it.

export interface Subsystem {
  name: string;
  rank: number;
  // What it does, as ARCHITECTURE.md says it.
  job: string;
  paths: string[];
}

export const subsystems: Subsystem[] = [
  {
    name: "platform",
    rank: 0,
    job: "storage, transactions, signals, HTTP plumbing",
    paths: [
      "platform/db",
      "platform/kernel",
      "platform/sync",
      "platform/http.ts",
      "platform/identity.ts",
    ],
  },
  {
    name: "journal",
    rank: 1,
    job: "records what happened in a thread",
    paths: [
      "threads/log.ts",
      "threads/store.ts",
      "threads/types.ts",
      "threads/transcripts.ts",
      "threads/delta-store.ts",
      "threads/parent.ts",
      "threads/titles.ts",
      "threads/history.ts",
      "threads/lists.ts",
      "threads/schema.ts",
      "execution/failure-text.ts",
    ],
  },
  {
    name: "tenancy",
    rank: 2,
    job: "who and where",
    paths: ["orgs", "spaces", "guests", "oauth"],
  },
  {
    name: "capabilities",
    rank: 3,
    job: "what the agent can reach",
    paths: [
      "models",
      "tools",
      "mcp",
      "skills",
      "environments",
      "files",
      "instructions",
      "memory",
      "execution/context.ts",
    ],
  },
  {
    name: "policy",
    rank: 4,
    job: "every may",
    paths: [
      "access",
      "tools/authority.ts",
      "tools/policies.ts",
      "tools/policy-store.ts",
      "calls/lifecycle.ts",
      "calls/influence.ts",
    ],
  },
  {
    name: "admission",
    rank: 5,
    job: "how work enters and changes threads",
    paths: ["queue", "schedules", "webhooks", "threads"],
  },
  {
    name: "runtime",
    rank: 6,
    job: "doing the work",
    paths: ["execution", "calls", "subagents", "tasks"],
  },
  {
    name: "views",
    rank: 7,
    job: "what people see",
    paths: ["views", "artifacts"],
  },
  {
    name: "app",
    rank: 8,
    job: "wiring",
    paths: [
      "app.ts",
      "main.ts",
      "compose.ts",
      "schema.ts",
      "schedules-and-webhooks.ts",
      "subsystems.ts",
      "testing",
    ],
  },
];
