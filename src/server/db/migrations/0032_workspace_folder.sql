-- Workspaces made as Unix users of their own are not folders the login user can reach; their rows
-- go, and each thread opens a new workspace when it next needs one.
DELETE FROM "thread_workspace";--> statement-breakpoint
ALTER TABLE "thread_workspace" ADD COLUMN "path" text;--> statement-breakpoint
ALTER TABLE "thread_workspace" DROP COLUMN "username";--> statement-breakpoint
ALTER TABLE "thread_workspace" DROP COLUMN "home";
