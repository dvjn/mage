ALTER TABLE "thread_workspace" DROP CONSTRAINT "thread_workspace_status_check";--> statement-breakpoint
ALTER TABLE "thread_workspace" DROP CONSTRAINT "thread_workspace_thread_id_thread_id_fk";
--> statement-breakpoint
ALTER TABLE "thread_workspace" ALTER COLUMN "thread_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "thread_workspace" ADD COLUMN "close_tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread_workspace" ADD CONSTRAINT "thread_workspace_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_workspace" ADD CONSTRAINT "thread_workspace_status_check" CHECK ("thread_workspace"."status" in ('opening', 'open', 'closing'));