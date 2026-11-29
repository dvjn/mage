# Agents

- Read `ARCHITECTURE.md` before changing code under `src/`: it holds the subsystems, trust boundaries and data rules every change follows.
- Before each commit, run `mise run check`, `mise run test:unit` and `mise run test:integration`, plus the e2e specs you touched.
- A change to queries also runs `mise run test:pg` with `TEST_DATABASE_URL` set to a Postgres database; the query budgets run only there.
- Query counts are approved as a snapshot: when a change alters what a path queries, `mise run test:pg -- -u` rewrites `src/server/budgets.snapshot.json`, and committing its diff with the change is the approval.
- Commit messages describe the diff: a lowercase type and a sentence-like subject, such as `fix: removing a host clears workspaces opened meanwhile`.
