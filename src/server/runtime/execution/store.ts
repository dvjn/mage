// Claims and lease checks are single conditional statements, so two workers never both hold a run.

import { and, asc, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { ulid } from "ulid";

import { thread } from "@/server/journal/thread/schema.ts";
import type { Db } from "@/server/platform/db/index.ts";
import { leasesOn } from "@/server/platform/sync/index.ts";
import { threadInput } from "@/server/admission/queue/schema.ts";
import { subagent } from "@/server/runtime/subagents/schema.ts";

import { type Lease, LeaseLost, type Run, type RunStore } from "./worker.ts";
import { run, runMachine } from "./schema.ts";

const columns = {
  id: run.id,
  threadId: run.threadId,
  branchId: run.branchId,
  status: run.status,
  wokenBySeq: run.wokenBySeq,
  model: run.model,
  askedModel: run.askedModel,
  askedEffort: run.askedEffort,
  continuesRunId: run.continuesRunId,
  reason: run.reason,
  createdBy: run.createdBy,
  attempt: run.attempt,
  cancelRequestedAt: run.cancelRequestedAt,
  cancelRequestedBy: run.cancelRequestedBy,
  cancelSilent: run.cancelSilent,
  leaseOwner: run.leaseOwner,
  leaseExpiresAt: run.leaseExpiresAt,
  leaseEpoch: run.leaseEpoch,
  inputTokens: run.inputTokens,
  outputTokens: run.outputTokens,
  createdAt: run.createdAt,
  startedAt: run.startedAt,
  endedAt: run.endedAt,
};

const ACTIVE = ["queued", "running", "waiting"] as const;

// Whether the run is in its thread's current branch, with the thread joined.
const inCurrent = sql`${run.branchId} = ${thread.currentBranchId}`;

const leases = leasesOn(run);

// The event that ends a run in each way it ends.
const ENDS = { completed: "complete", failed: "fail", cancelled: "cancel" } as const;

export function createRunStore(db: Db): RunStore {
  function held(lease: Lease) {
    return and(eq(run.id, lease.runId), leases.held(lease), eq(run.status, "running"));
  }

  function staleWhere() {
    return and(runMachine.from("takeOver", run.status), leases.expired());
  }

  function take(event: "claim" | "takeOver", owner: string, leaseMs: number) {
    return {
      ...runMachine.to(event),
      ...leases.take(owner, leaseMs),
      startedAt: sql`coalesce(${run.startedAt}, ${new Date()})`,
      updatedAt: new Date(),
    };
  }

  // The branch the thread's people see, as SQL.
  const currentOf = (threadId: string) =>
    sql`(select ${thread.currentBranchId} from ${thread} where ${thread.id} = ${threadId})`;

  async function activeOn(branchId: string | ReturnType<typeof sql>) {
    return (
      (
        await db
          .select(columns)
          .from(run)
          .where(and(eq(run.branchId, branchId), inArray(run.status, ACTIVE)))
          .limit(1)
      )[0] ?? null
    );
  }

  async function active(threadId: string) {
    return activeOn(currentOf(threadId));
  }

  return {
    // In the thread's current branch when none is named.
    async create({ branchId, ...input }) {
      return (
        await db
          .insert(run)
          .values({
            id: ulid(),
            status: "queued",
            ...input,
            branchId: branchId ?? currentOf(input.threadId),
          })
          .returning(columns)
      )[0]!;
    },

    activeOn,

    async find(id) {
      return (await db.select(columns).from(run).where(eq(run.id, id)).limit(1))[0] ?? null;
    },

    async latestIn(threadIds) {
      if (threadIds.length === 0) return [];
      return await db
        .selectDistinctOn([run.threadId], columns)
        .from(run)
        .innerJoin(thread, eq(thread.id, run.threadId))
        .where(and(inArray(run.threadId, threadIds), inCurrent))
        .orderBy(run.threadId, desc(run.createdAt), desc(run.id));
    },

    async activeOnCurrent(threadIds) {
      if (threadIds.length === 0) return [];
      return await db
        .select(columns)
        .from(run)
        .innerJoin(thread, eq(thread.id, run.threadId))
        .where(and(inArray(run.threadId, threadIds), inArray(run.status, ACTIVE), inCurrent));
    },

    async latest(threadId) {
      return (
        (
          await db
            .select(columns)
            .from(run)
            .where(and(eq(run.threadId, threadId), eq(run.branchId, currentOf(threadId))))
            .orderBy(desc(run.createdAt), desc(run.id))
            .limit(1)
        )[0] ?? null
      );
    },

    active,

    async activeThreadIds() {
      return (
        await db.select({ threadId: run.threadId }).from(run).where(inArray(run.status, ACTIVE))
      ).map((row) => row.threadId);
    },

    // Each thread's run in its current branch comes after any in its others.
    async activeInSpace(spaceId) {
      return await db
        .select(columns)
        .from(run)
        .innerJoin(thread, eq(thread.id, run.threadId))
        .where(and(eq(thread.spaceId, spaceId), inArray(run.status, ACTIVE)))
        .orderBy(inCurrent);
    },

    // Threads with an input that starts the agent, a person's message or a notice that wakes it,
    // waiting on their current branch and no run under way there; not a log copied in with no
    // runs of its own, which waits for whatever starts it next, nor a retired subagent's. A
    // subagent's thread held back before its first run counts.
    async stranded() {
      const rows = await db
        .selectDistinct({ threadId: threadInput.threadId })
        .from(threadInput)
        .innerJoin(thread, eq(thread.id, threadInput.threadId))
        .where(
          and(
            eq(threadInput.status, "waiting"),
            eq(threadInput.branchId, thread.currentBranchId),
            sql`(${threadInput.kind} = 'message' or ${threadInput.wake})`,
            sql`(${thread.rootThreadId} is not null
                 or exists (select 1 from ${run} where ${run.threadId} = ${thread.id}))`,
            sql`not exists (select 1 from ${subagent} where ${subagent.threadId} = ${thread.id}
                             and ${subagent.archivedAt} is not null)`,
            sql`not exists (select 1 from ${run} where ${run.branchId} = ${thread.currentBranchId}
                             and ${run.status} in ${sql.raw(`(${ACTIVE.map((s) => `'${s}'`).join(", ")})`)})`,
          ),
        )
        .orderBy(asc(threadInput.threadId));
      return rows.map((row) => row.threadId);
    },

    async activeIn(threadIds) {
      if (threadIds.length === 0) return [];
      return await db
        .select(columns)
        .from(run)
        .innerJoin(thread, eq(thread.id, run.threadId))
        .where(and(inArray(run.threadId, threadIds), inArray(run.status, ACTIVE)))
        .orderBy(inCurrent);
    },

    // Each run under way there that nobody asked to stop yet, locked in id order, then in one
    // statement: the request, who made it and whether the thread's starter is told, and a run that
    // waits is queued again for a worker to end. Inside the caller's transaction.
    async stop(target, by, silent, at) {
      const where =
        "threadId" in target
          ? eq(run.branchId, currentOf(target.threadId))
          : "branchId" in target
            ? eq(run.branchId, target.branchId)
            : "spaceId" in target
              ? sql`${run.threadId} in (select ${thread.id} from ${thread} where ${thread.spaceId} = ${target.spaceId})`
              : sql`${run.threadId} in (select t.id from ${thread} t join space s on s.id = t.space_id
                                         where s.organization_id = ${target.orgId})`;
      const asked = and(inArray(run.status, ACTIVE), isNull(run.cancelRequestedAt));
      const ids = (
        await db
          .select({ id: run.id })
          .from(run)
          .where(and(where, asked))
          .orderBy(asc(run.id))
          .for("update")
      ).map((one) => one.id);
      if (ids.length === 0) return [];
      return await db
        .update(run)
        .set({
          cancelRequestedAt: at,
          cancelRequestedBy: by,
          cancelSilent: silent,
          status: sql`case when ${run.status} = 'waiting' then 'queued' else ${run.status} end`,
          updatedAt: at,
        })
        .where(and(inArray(run.id, ids), asked))
        .returning(columns);
    },

    // The oldest queued run another worker is not claiming at the same moment.
    async claim(owner, leaseMs) {
      const next = db
        .select({ id: run.id })
        .from(run)
        .where(runMachine.from("claim", run.status))
        .orderBy(asc(run.id))
        .limit(1)
        .for("no key update", { skipLocked: true });
      return (
        (
          await db
            .update(run)
            .set(take("claim", owner, leaseMs))
            .where(and(runMachine.from("claim", run.status), eq(run.id, sql`(${next})`)))
            .returning(columns)
        )[0] ?? null
      );
    },

    async takeOver(id, owner, leaseMs) {
      return (
        (
          await db
            .update(run)
            .set(take("takeOver", owner, leaseMs))
            .where(and(eq(run.id, id), staleWhere()))
            .returning(columns)
        )[0] ?? null
      );
    },

    async stale() {
      return await db.select(columns).from(run).where(staleWhere()).orderBy(asc(run.id));
    },

    // Locks the run's row in share mode until the caller's transaction ends, so a takeover, whose
    // update locks it for no key update, waits for the write that checked the lease to commit and
    // only then takes the run. Key share would not make it wait. With `thread`, the run's thread
    // is locked for no key update first, in the same statement, as a write to it locks it.
    // `notify` is an expression the statement selects too, so what it notifies costs no statement.
    async hold(lease, withThread = false, notify) {
      const locked = withThread
        ? exists(
            db
              .select({ id: thread.id })
              .from(thread)
              .where(eq(thread.id, run.threadId))
              .for("no key update"),
          )
        : undefined;
      const found = (
        await db
          .select({ ...columns, ...(notify && { notified: notify }) })
          .from(run)
          .where(and(held(lease), locked))
          .limit(1)
          .for("share")
      )[0];
      if (!found) throw new LeaseLost(lease.runId);
      const { notified: _, ...row } = found as typeof found & { notified?: unknown };
      return row;
    },

    async renew(lease, leaseMs) {
      const row = (
        await db
          .update(run)
          .set({ ...leases.renew(leaseMs), updatedAt: new Date() })
          .where(held(lease))
          .returning(columns)
      )[0];
      if (!row) throw new LeaseLost(lease.runId);
      return row;
    },

    async expire(lease) {
      await db
        .update(run)
        .set({ ...leases.expire(), updatedAt: new Date() })
        .where(held(lease));
    },

    async setModel(lease, model) {
      const row = (
        await db
          .update(run)
          .set({ model, updatedAt: new Date() })
          .where(held(lease))
          .returning({ id: run.id })
      )[0];
      if (!row) throw new LeaseLost(lease.runId);
    },

    // Refused once someone asked the run to stop: its holder ends it then.
    async wait(lease) {
      const row = (
        await db
          .update(run)
          .set({ ...runMachine.to("wait"), ...leases.release(), updatedAt: new Date() })
          .where(
            and(held(lease), runMachine.from("wait", run.status), isNull(run.cancelRequestedAt)),
          )
          .returning(columns)
      )[0];
      if (row) return row;
      const still = await db.select({ id: run.id }).from(run).where(held(lease)).limit(1);
      if (still.length === 0) throw new LeaseLost(lease.runId);
      return null;
    },

    async resume(runId) {
      const row = (
        await db
          .update(run)
          .set({ ...runMachine.to("resume"), updatedAt: new Date() })
          .where(and(eq(run.id, runId), runMachine.from("resume", run.status)))
          .returning({ id: run.id })
      )[0];
      return !!row;
    },

    async end(lease, { status, usage }): Promise<Run> {
      const now = new Date();
      const row = (
        await db
          .update(run)
          .set({
            ...runMachine.to(ENDS[status]),
            ...(usage && { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }),
            ...leases.release(),
            endedAt: now,
            updatedAt: now,
          })
          .where(and(held(lease), runMachine.from(ENDS[status], run.status)))
          .returning(columns)
      )[0];
      if (!row) throw new LeaseLost(lease.runId);
      return row;
    },
  };
}
