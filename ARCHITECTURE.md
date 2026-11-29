# Architecture

How Mage's code is organised and the rules it follows. Each rule says why; where a check enforces it, the rule names the check. Rules marked **target** are agreed but not yet true everywhere: new code follows them, and old code moves toward them as it is touched.

## Product invariants

These shape the code more than any layering does.

- A thread has many people and one agent. Runs, ordering, steering, attribution and streaming are designed for people acting at once.
- Each branch of a thread (retry, restore, fork) is its own history. The agent reads only its branch; nothing from other branches reaches the model.
- The backend owns meaning: transcript rows, row state, statuses and which actions are allowed. The web client renders what the server sends plus local UI state (drafts, scroll, open panels, streamed text being assembled).
- Sign-in and the directory sit behind ports. Space roles, guests and tool levels are Mage's own.

## Subsystems

The server is grouped into ranked subsystems, each with one job. `src/server/app/subsystems.ts` maps every server folder, or file where a folder splits, to its subsystem; the lint rules in `vite.config.ts` and `src/server/architecture.test.ts` read it. `src/shared` holds the contracts both sides use and sits below everything.

| Rank | Subsystem      | Job                                  | Takes in `src/server` today                                                                                                                                                                                     |
| ---- | -------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `platform`     | Storage, transactions, signals, HTTP | `platform/`: `db`, `kernel`, `sync`, `http.ts`, the principal (`identity.ts`)                                                                                                                                   |
| 1    | `journal`      | Records what happened in a thread    | `journal/`: `thread` (store, types, lists, titles), `log` (log, deltas), `transcripts` (transcripts, history, compaction reads, failure text), `notices`                                                        |
| 2    | `tenancy`      | Who and where                        | `tenancy/`: `orgs`, `spaces`, `guests` (membership), `oauth` (sign-ins under way), `scopes` (the shapes of a thread scope)                                                                                      |
| 3    | `capabilities` | What the agent can reach             | `capabilities/`: `models`, `tools` (registry, scope, search, settings, signatures), `mcp`, `skills`, `environments`, `files`, `instructions`, `memory`, `agent` (the agent's context)                           |
| 4    | `policy`       | Every "may"                          | `policy/`: `access` (the reader, require, scopes, the agent's scope, guest standing), `rules` (authority, policies, policy store, their routes), `judgement` (judging a call, an approval holding), `influence` |
| 5    | `admission`    | How work enters and changes threads  | `admission/`: `queue` (posts, the queue, admission), `schedules`, `webhooks`, the rule both keep (`schedules-and-webhooks.ts`), `threads` (thread writes, branches, asides, commands)                           |
| 6    | `runtime`      | Doing the work                       | `runtime/`: `execution` (runs, the worker, compaction, the agent's view, the Thread and Rich replies toolsets), `calls` (running a call, jobs, scripts, live output), `subagents`, `tasks`                      |
| 7    | `views`        | What people see                      | `views/`: a thread, its rows and tray, the lists, what waits on a reader, reads, follows and levels; `artifacts` (pages, origins, previews; its toolset registered by `app`)                                    |
| 8    | `app`          | Wiring                               | `app/`: `app.ts`, `main.ts`, `compose.ts`, `schema.ts`, `subsystems.ts`, `testing`                                                                                                                              |

- **Ranks.** A module imports from its own subsystem or a lower rank, never a higher one. Table files (`schema.ts`) may import each other at any rank, for foreign keys and migrations. Tests may import anything in their own module plus `app/testing`. Checked by the rank rule in `vite.config.ts` and by the architecture test. An upward import fails both unless it is listed per file in `src/server/app/subsystems.exceptions.json`, which is empty; the test also fails on a listed one that no longer occurs, so the list only shrinks.
- **No runtime cycles.** Two subsystems never load each other at runtime; type-only imports don't count. Checked by the architecture test, against the cycles listed beside the exceptions.
- **One interface.** A module is a folder of flat files plus `index.ts`, its public interface, or a single file; `views` keeps its own files as one module beside `views/artifacts`. Another subsystem reaches a module only through that file, but for its tables (`schema.ts`) and routes; table files and tests may reach past it. Routes stay beside their module (`routes.ts`), and only `app` mounts them. Where a dependency would point up, the lower module declares a port (`ports.ts`) and `app` plugs in the implementation. Checked by the architecture test.
- **Split by job.** Where a file's functions belong to two ranks, each goes by what it does: deciding a "may" is `policy`, describing or running a tool is `capabilities`.

## Trust boundaries

Untrusted input becomes trusted values at a few boundaries, each with one **gate**. Code behind a gate trusts what the gate produced and does not check it again.

| Boundary                            | Untrusted input                 | Gate produces                       |
| ----------------------------------- | ------------------------------- | ----------------------------------- |
| HTTP and streams                    | Session, path ids, request body | A principal and an authorized scope |
| Webhooks and schedules              | Signature, payload              | A principal acting for the org      |
| Agent tool calls                    | What the model asks for         | An allowed, policy-checked action   |
| Hosts, MCP servers, model providers | Their responses                 | Parsed, scoped results              |

**Target.** `policy/access` is the only code that produces an authorized scope (principal, space, role, thread rows). A function that receives a scope trusts it; a function that holds only an id goes through `policy/access`. The type makes the difference visible, so the compiler enforces it.

## Data

Every path is three steps:

1. **Gate**: load and authorize what the path needs, once, as sets.
2. **Decide**: a pure function from rows to a decision or a set of changes. No database, clock or network.
3. **Apply**: one unit of work that writes the changes and returns what it wrote.

The rules behind it:

- **Ids at the edge, rows inside.** Routes, stream handlers and run steps turn ids into rows once and pass the rows down. A function that takes a `Thread` cannot quietly fetch it again, and its signature shows what it depends on.
- **Sets across seams.** An interface used by a list takes the whole list. The loop lives inside one query, never around many calls.
- **Query count is flat.** Reading a list, feed or stream costs the same number of queries for 2 items as for 200. Checked by the query budgets in `src/server/budgets.integration.test.ts`: shape assertions (N=2 equals N=20), and a snapshot of each path's statements, counted by the function that asked, so a read that runs twice or once per item shows in the diff of the change that made it. The paths that still grow are named there, each with why; an entry leaves when its path is fixed. **Target**: that list is empty.
- **Stamps, not re-reads.** **Target.** Each thread carries a version stamp; "did anything change" is one cheap read of it, not a rebuild.
- **A write is one unit.** It locks, changes and returns what it wrote, in one transaction, without reading back what it just wrote.
- **Push what changed.** A write announces what changed; listeners update from that, once per burst, rather than each rebuilding from scratch.
- **Re-read on purpose.** Some reads must be fresh (a lease, a post's state before acting on it). Those stay explicit, with a comment saying why. Mage has no ambient request cache, so a deliberate re-read is never silently served stale.
- **Locks in one order.** A path that writes both a thread and its workspaces holds the thread first.

## Queries and stores

A feature reaches another through its service; only the entry point wires stores. Checked by the `storeOfAnother` rule in `vite.config.ts`.

**Target**, replacing that rule once the subsystems are enforced: a query may join tables of its own rank or lower, and a feature exposes read ports to higher ranks. Ports that cross a rank take rows and sets, never one id at a time.

## Code

- Before building, find the abstraction or component that already does the job and extend it. One owner per concept; names match the owning subsystem. When an abstraction doesn't fit, say so rather than fork it.
- Reach for an existing library, a config option of a tool already in use, or the official recipe before custom code; custom code says why.
- Config fields, env vars, ignore entries and dependencies arrive in the commit that first uses them, each new dependency in its own commit.
- Names describe their meaning in Mage (`AUTH_SECRET`), not the library behind them; library names stay inside adapters. Model-facing tool names use generic or protocol words (`host`, `system`).
- Comments explain intent or what the code can't say, and stay true as the code changes.
- Tests cover Mage's own logic and wiring; library behaviour is the library's to test. Pure decisions get unit tests; gates and applies get database tests.
