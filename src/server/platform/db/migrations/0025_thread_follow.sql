CREATE TABLE "thread_follow" (
	"user_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"following" boolean NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "thread_follow_user_id_thread_id_pk" PRIMARY KEY("user_id","thread_id")
);
--> statement-breakpoint
ALTER TABLE "thread_follow" ADD CONSTRAINT "thread_follow_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_follow" ADD CONSTRAINT "thread_follow_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Everyone who has written in a thread, or in a subagent's under it, follows it. A fork's copies
-- of the messages before it were not written there.
INSERT INTO "thread_follow" ("user_id", "thread_id", "following", "changed_at")
SELECT DISTINCT e."actor_user_id", coalesce(t."root_thread_id", t."id"), true, now()
  FROM "thread_event" e
  JOIN "thread" t ON t."id" = e."thread_id"
  JOIN "user" u ON u."id" = e."actor_user_id"
 WHERE e."type" = 'message' AND e."actor_kind" = 'user'
   AND NOT EXISTS (SELECT 1 FROM "thread_event" f
                    WHERE f."thread_id" = e."thread_id" AND f."type" = 'thread.forked'
                      AND f."seq" > e."seq")
ON CONFLICT DO NOTHING;