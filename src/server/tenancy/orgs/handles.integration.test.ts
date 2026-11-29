import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import * as schema from "@/server/app/schema.ts";
import { openStoreDatabase } from "@/server/app/testing/database.ts";

async function setup() {
  const db = openStoreDatabase();
  const handleOf = async (userId: string) =>
    (
      await db
        .select({ handle: schema.userHandle.handle })
        .from(schema.userHandle)
        .where(eq(schema.userHandle.userId, userId))
    )[0]?.handle;
  const digestOf = async (userId: string) =>
    (await db.execute<{ digest: string }>(sql`select user_handle_digest(${userId}) as digest`))
      .rows[0]!.digest;
  const signUp = async (id: string) =>
    db.insert(schema.user).values({ id, name: "Ada Lovelace", email: `${id}@example.com` });
  return { db, handleOf, digestOf, signUp };
}

describe("people's handles", () => {
  it("are six characters of the id's digest, given as the user is made", async () => {
    const { handleOf, digestOf, signUp } = await setup();
    await signUp("01JAAAAAAAAAAAAAAAAAAAAAAA");
    await signUp("01JAAAAAAAAAAAAAAAAAAAAAAB");
    const one = await handleOf("01JAAAAAAAAAAAAAAAAAAAAAAA");
    expect(one).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(one).toBe((await digestOf("01JAAAAAAAAAAAAAAAAAAAAAAA")).slice(0, 6));
    // Ids made at the same moment still differ.
    expect(await handleOf("01JAAAAAAAAAAAAAAAAAAAAAAB")).not.toBe(one);
  });

  it("lengthen for whoever comes after a clash, and never change for anyone else", async () => {
    const { db, handleOf, digestOf, signUp } = await setup();
    await signUp("ada");
    // Ada holds the six characters Grace's digest starts with.
    const taken = (await digestOf("grace")).slice(0, 6);
    await db
      .update(schema.userHandle)
      .set({ handle: taken })
      .where(eq(schema.userHandle.userId, "ada"));
    await signUp("grace");
    expect(await handleOf("grace")).toBe((await digestOf("grace")).slice(0, 7));
    expect(await handleOf("ada")).toBe(taken);

    // Joining and leaving an org, and others leaving altogether, change no one's.
    const createdAt = new Date();
    await db
      .insert(schema.organization)
      .values({ id: "acme", name: "Acme", slug: "acme", kind: "team", createdAt });
    await db.insert(schema.member).values({
      id: "m1",
      organizationId: "acme",
      userId: "ada",
      role: "member",
      createdAt,
    });
    await db.delete(schema.member).where(eq(schema.member.id, "m1"));
    const graces = await handleOf("grace");
    await db.delete(schema.user).where(eq(schema.user.id, "grace"));
    await signUp("alan");
    expect(await handleOf("ada")).toBe(taken);
    // A user gone altogether keeps theirs, so no one else is given it.
    expect(await handleOf("grace")).toBe(graces);
  });
});
