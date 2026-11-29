# Architecture

How Mage's code is organised and the rules it follows. Each rule says why; where a check enforces it, the rule names the check. Rules marked **target** are agreed but not yet true everywhere: new code follows them, and old code moves toward them as it is touched.

## Product invariants

These shape the code more than any layering does.

- A thread has many people and one agent. Runs, ordering, steering, attribution and streaming are designed for people acting at once.
- Each branch of a thread (retry, restore, fork) is its own history. The agent reads only its branch; nothing from other branches reaches the model.
- The backend owns meaning: transcript rows, row state, statuses and which actions are allowed. The web client renders what the server sends plus local UI state (drafts, scroll, open panels, streamed text being assembled).
- Sign-in and the directory sit behind ports. Space roles, guests and tool levels are Mage's own.

## Subsystems

**Target.** The server is grouped into ranked subsystems. A module imports from its own subsystem or a lower rank; a higher rank reaches down, never up. `src/shared` holds the contracts both sides use and sits below everything.

| Rank | Subsystem    | Folders in `src/server`                                            | Owns                                                                   |
| ---- | ------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 0    | Platform     | `db`, `kernel`, `sync`, `http`, `testing`                          | Database access, transactions and locks, change signals, HTTP plumbing |
| 1    | Identity     | `orgs`, `spaces`, `guests`, `access`, `oauth`                      | Who someone is and what they may do                                    |
| 2    | Capabilities | `models`, `tools`, `mcp`, `skills`, `environments`                 | What the agent can use                                                 |
| 3    | Runtime      | `execution`, `calls`, `subagents`, `queue`, `tasks`                | Running the agent                                                      |
| 4    | Conversation | `threads`, `files`, `artifacts`, `memory`, `instructions`, `views` | Threads and what people see of them                                    |
| 5    | Automation   | `schedules`, `webhooks`                                            | Work that starts without a person                                      |
| 6    | Entry        | `app.ts`, `compose.ts`, `schema.ts`                                | Wiring every subsystem together and mounting routes                    |

The thread log (append, lock, lease) is the piece Runtime and Conversation both build on; it belongs at or below Runtime's rank, with the scope types it passes.

`src/web` mirrors the same names: Identity, Capabilities and Conversation pages over a shared shell.

## Trust boundaries

Untrusted input becomes trusted values at a few boundaries, each with one **gate**. Code behind a gate trusts what the gate produced and does not check it again.

| Boundary                            | Untrusted input                 | Gate produces                       |
| ----------------------------------- | ------------------------------- | ----------------------------------- |
| HTTP and streams                    | Session, path ids, request body | A principal and an authorized scope |
| Webhooks and schedules              | Signature, payload              | A principal acting for the org      |
| Agent tool calls                    | What the model asks for         | An allowed, policy-checked action   |
| Hosts, MCP servers, model providers | Their responses                 | Parsed, scoped results              |

**Target.** `access` is the only code that produces an authorized scope (principal, space, role, thread rows). A function that receives a scope trusts it; a function that holds only an id goes through `access`. The type makes the difference visible, so the compiler enforces it.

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
