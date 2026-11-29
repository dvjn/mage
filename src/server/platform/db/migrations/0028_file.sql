CREATE TABLE "file" (
	"id" text PRIMARY KEY NOT NULL,
	"uploaded_by" text,
	"media_type" text NOT NULL,
	"name" text,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "thread_file" (
	"thread_id" text NOT NULL,
	"file_id" text NOT NULL,
	CONSTRAINT "thread_file_thread_id_file_id_pk" PRIMARY KEY("thread_id","file_id")
);
--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_uploaded_by_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_file" ADD CONSTRAINT "thread_file_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_file" ADD CONSTRAINT "thread_file_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "thread_file_file_idx" ON "thread_file" USING btree ("file_id");