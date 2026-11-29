CREATE TABLE "thread_workspace" (
	"id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"host_id" text NOT NULL,
	"username" text NOT NULL,
	"home" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"opened_at" timestamp with time zone,
	CONSTRAINT "thread_workspace_status_check" CHECK ("thread_workspace"."status" in ('opening', 'open'))
);
--> statement-breakpoint
ALTER TABLE "thread_workspace" ADD CONSTRAINT "thread_workspace_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_workspace" ADD CONSTRAINT "thread_workspace_host_id_environment_host_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."environment_host"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "thread_workspace_thread_host_idx" ON "thread_workspace" USING btree ("thread_id","host_id");--> statement-breakpoint
CREATE INDEX "thread_workspace_host_idx" ON "thread_workspace" USING btree ("host_id");