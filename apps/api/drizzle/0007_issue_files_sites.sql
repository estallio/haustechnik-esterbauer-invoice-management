CREATE TABLE "customer_sites" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"name" text NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text DEFAULT 'upload' NOT NULL,
	"document_id" text,
	"customer_id" text,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "files_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "files_owner_check" CHECK (num_nonnulls("files"."document_id", "files"."customer_id") = 1),
	CONSTRAINT "files_kind_check" CHECK ("files"."kind" = 'upload' or ("files"."kind" = 'issued_pdf' and "files"."document_id" is not null))
);
--> statement-breakpoint
-- "Export" is now called "issue" (Rechnung ausstellen); issued PDFs are files (content in the file storage). PDFs
-- stored in "document_exports" can't be moved by SQL – refuse instead of losing them (no installation has any yet).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "document_exports") THEN
    RAISE EXCEPTION 'document_exports contains PDFs – move them to the file storage before migrating';
  END IF;
END $$;
--> statement-breakpoint
DROP TABLE "document_exports" CASCADE;--> statement-breakpoint
ALTER TABLE "app_settings" RENAME COLUMN "agents_may_export" TO "agents_may_issue";--> statement-breakpoint
ALTER TABLE "documents" RENAME COLUMN "exported_at" TO "issued_at";--> statement-breakpoint
UPDATE "number_ranges" SET "assign_on" = 'issue' WHERE "assign_on" = 'export';--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "site_id" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "site" jsonb;--> statement-breakpoint
ALTER TABLE "customer_sites" ADD CONSTRAINT "customer_sites_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_sites_customer_id_idx" ON "customer_sites" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "files_document_id_idx" ON "files" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE INDEX "files_customer_id_idx" ON "files" USING btree ("customer_id","created_at");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_site_id_customer_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."customer_sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_site_id_idx" ON "documents" USING btree ("site_id");