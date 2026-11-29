-- Each host has the folder its workspaces are made in; hosts already added keep the one they used.
ALTER TABLE "environment_host" ADD COLUMN "workspace_folder" text DEFAULT '~/agent-workspaces' NOT NULL;--> statement-breakpoint
ALTER TABLE "environment_host_draft" ADD COLUMN "workspace_folder" text DEFAULT '~/agent-workspaces' NOT NULL;