CREATE TABLE "environment_host" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"space_id" text,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"address" text NOT NULL,
	"port" integer NOT NULL,
	"login" text NOT NULL,
	"public_key" text NOT NULL,
	"key_version" integer NOT NULL,
	"sealed_key" "bytea" NOT NULL,
	"host_key" text,
	"status" text NOT NULL,
	"error" text,
	"checked_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "environment_host" ADD CONSTRAINT "environment_host_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_host" ADD CONSTRAINT "environment_host_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_host" ADD CONSTRAINT "environment_host_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "environment_host_name_idx" ON "environment_host" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE INDEX "environment_host_space_idx" ON "environment_host" USING btree ("space_id");