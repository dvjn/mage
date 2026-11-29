import { sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { setup } from "./workspace.ts";
import { grouped, queries } from "./tracing.ts";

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

  it("groups the statements by the function that asked and its caller in another file, with no lines", async () => {
    const { db, transact } = setup();
    // Named by the function that awaits each, and the work that calls it from another file.
    async function again() {
      await db.execute(sql`select ${"same"}::text`);
    }
    const { statements } = await queries(async () => {
      await again();
      await again();
      await transact(async () => {
        await db.execute(sql`select 1`);
      });
    });
    expect(grouped(statements)).toEqual([
      "<anonymous> (app/testing/tracing.integration.test.ts) × 1",
      "again (app/testing/tracing.integration.test.ts) × 2",
      expect.stringMatching(/^begin .*\(app\/testing\/tracing\.integration\.test\.ts\) × 1$/),
      expect.stringMatching(/^commit .*\(app\/testing\/tracing\.integration\.test\.ts\) × 1$/),
    ]);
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
