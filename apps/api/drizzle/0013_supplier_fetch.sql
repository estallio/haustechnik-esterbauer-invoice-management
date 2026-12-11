CREATE TABLE "supplier_fetch_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"supplier_id" text NOT NULL,
	"source" text NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "supplier_fetched_files" (
	"supplier_id" text NOT NULL,
	"file_key" text NOT NULL,
	"version" text NOT NULL,
	"sha256" text,
	"import_id" text,
	"note" text,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "supplier_fetched_files_supplier_id_file_key_version_pk" PRIMARY KEY("supplier_id","file_key","version")
);
--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "auto_fetch" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_fetch_runs" ADD CONSTRAINT "supplier_fetch_runs_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_fetched_files" ADD CONSTRAINT "supplier_fetched_files_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_fetch_runs_supplier_idx" ON "supplier_fetch_runs" USING btree ("supplier_id","started_at");