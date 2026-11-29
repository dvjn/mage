CREATE TABLE "environment_host_draft" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"space_id" text,
	"created_by" text NOT NULL,
	"address" text NOT NULL,
	"port" integer NOT NULL,
	"login" text NOT NULL,
	"host_key" text NOT NULL,
	"public_key" text NOT NULL,
	"key_version" integer NOT NULL,
	"sealed_key" "bytea" NOT NULL,
	"access_works" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "environment_host_draft" ADD CONSTRAINT "environment_host_draft_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_host_draft" ADD CONSTRAINT "environment_host_draft_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_host_draft" ADD CONSTRAINT "environment_host_draft_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "environment_host_draft_expires_idx" ON "environment_host_draft" USING btree ("expires_at");