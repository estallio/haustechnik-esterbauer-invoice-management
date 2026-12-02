-- Export timestamp of documents (numbers of invoices are assigned at export) and per-type assignment time of
-- number ranges (`create` | `export`, NULL = default: offers on create, invoices on export).
ALTER TABLE "documents" ADD COLUMN "exported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "number_ranges" ADD COLUMN "assign_on" text;