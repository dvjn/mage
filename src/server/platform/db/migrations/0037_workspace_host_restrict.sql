ALTER TABLE "thread_workspace" DROP CONSTRAINT "thread_workspace_host_id_environment_host_id_fk";
--> statement-breakpoint
ALTER TABLE "thread_workspace" ADD CONSTRAINT "thread_workspace_host_id_environment_host_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."environment_host"("id") ON DELETE restrict ON UPDATE no action;