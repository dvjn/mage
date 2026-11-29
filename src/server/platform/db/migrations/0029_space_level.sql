CREATE TABLE "space_level" (
	"user_id" text NOT NULL,
	"space_id" text NOT NULL,
	"level" text NOT NULL,
	"level_at" timestamp with time zone NOT NULL,
	"follow_new_at" timestamp with time zone,
	CONSTRAINT "space_level_user_id_space_id_pk" PRIMARY KEY("user_id","space_id")
);
--> statement-breakpoint
ALTER TABLE "space_level" ADD CONSTRAINT "space_level_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_level" ADD CONSTRAINT "space_level_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;