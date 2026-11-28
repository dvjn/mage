import { sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { setup } from "./workspace.ts";
import { describeRepeats, queries, repeated, repeatKey } from "./tracing.ts";

describe.skipIf(!process.env.TEST_DATABASE_URL)("counting queries", () => {
  it("counts the queries of the work, in and out of transactions", async () => {
    const { db, transact } = setup();
    const { count, texts } = await queries(async () => {
      await db.execute(sql`select 1`);
      await transact(async () => {
        await db.execute(sql`select 2`);
      });
    });
    expect(texts.map((text) => text.toLowerCase())).toEqual([
      "select 1",
      "begin",
      "select 2",
      "commit",
    ]);
    expect(count).toBe(4);
  });

  it("names the reads made again with the same values, and those made with others more than a few times, with who asked", async () => {
    const { db, transact } = setup();
    // Named by the function that awaits each.
    async function again() {
      await db.execute(sql`select ${"same"}::text`);
    }
    async function each(n: number) {
      await db.execute(sql`select ${n}::int as each`);
    }
    const { statements } = await queries(async () => {
      await again();
      await again();
      for (let n = 0; n < 4; n += 1) await each(n);
      // A few with different values, writes and transactions are no repeats.
      for (let n = 0; n < 3; n += 1) await db.execute(sql`select ${n}::int as few`);
      await transact(async () => {
        await db.execute(sql`create temporary table scratch (n int)`);
        await db.execute(sql`insert into scratch values (1)`);
      });
      await transact(async () => {
        await db.execute(sql`insert into scratch values (1)`);
      });
    });
    const found = repeated(statements);
    expect(found.map(repeatKey)).toEqual([
      "each (testing/tracing.integration.test.ts) 4×",
      "again (testing/tracing.integration.test.ts) 2× (1 distinct)",
    ]);
    // Each place that asked, with the functions above it.
    const asked = expect.stringMatching(
      /^1× again \(testing\/tracing\.integration\.test\.ts:\d+\) < /,
    );
    expect(found[1]!.callers).toEqual([asked, asked]);
    expect(describeRepeats(found)).toContain(`select $1::int as each`);
  });

  it("counts none of work outside it, at once or on a timer", async () => {
    const { db, sync } = setup();
    const other = db.execute(sql`select 'elsewhere'`);
    const ticker = sync.ticker("tick", async () => db.execute(sql`select 'tick'`), 60_000);
    const { count } = await queries(async () => {
      await ticker.now();
      await db.execute(sql`select 'mine'`);
    });
    await other;
    await ticker.stop();
    // A pass is no part of the work that asked for it.
    expect(count).toBe(1);
  });
});
