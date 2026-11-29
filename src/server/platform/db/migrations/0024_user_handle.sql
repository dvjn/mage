CREATE TABLE "user_handle" (
	"user_id" text PRIMARY KEY NOT NULL,
	"handle" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "user_handle_handle_idx" ON "user_handle" USING btree ("handle");--> statement-breakpoint
-- The characters a user's handle is the start of: their id's md5 in 25 characters of Crockford
-- base32. Handles are recorded in memory, so this never changes.
CREATE FUNCTION "user_handle_digest"(id text) RETURNS text AS $$
  SELECT string_agg(
    substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ',
      get_bit(b, i * 5) + 2 * get_bit(b, i * 5 + 1) + 4 * get_bit(b, i * 5 + 2)
        + 8 * get_bit(b, i * 5 + 3) + 16 * get_bit(b, i * 5 + 4) + 1, 1),
    '' ORDER BY i)
  FROM (SELECT decode(md5(id), 'hex') AS b) AS digest, generate_series(0, 24) AS i
$$ LANGUAGE sql IMMUTABLE;--> statement-breakpoint
-- Gives the user the shortest start of their digest, six characters at least, that no one holds;
-- a clash with a handle given at the same moment tries the next length.
CREATE FUNCTION "user_handle_give"(id text) RETURNS void AS $$
DECLARE
  digest text := "user_handle_digest"(id);
BEGIN
  FOR size IN 6..char_length(digest) LOOP
    INSERT INTO "user_handle" ("user_id", "handle") VALUES (id, left(digest, size))
      ON CONFLICT DO NOTHING;
    IF EXISTS (SELECT 1 FROM "user_handle" WHERE "user_id" = id) THEN RETURN; END IF;
  END LOOP;
  INSERT INTO "user_handle" ("user_id", "handle") VALUES (id, digest || '-' || id);
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE FUNCTION "user_handle_new"() RETURNS trigger AS $$
BEGIN
  PERFORM "user_handle_give"(NEW."id");
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
-- Every way a user is made, by the auth library, the directory or a test, gives them a handle.
CREATE TRIGGER "user_handle_new" AFTER INSERT ON "user" FOR EACH ROW EXECUTE FUNCTION "user_handle_new"();--> statement-breakpoint
-- Users made before handles, oldest first, so that of two that clash the older keeps the shorter.
DO $$
DECLARE
  person record;
BEGIN
  FOR person IN SELECT "id" FROM "user" ORDER BY "created_at", "id" LOOP
    PERFORM "user_handle_give"(person."id");
  END LOOP;
END;
$$;
