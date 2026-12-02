-- Deleting is permanent now (no soft delete): remove soft-deleted rows for good before dropping `deleted_at`
-- (their number reservations go with them via ON DELETE CASCADE), then link `source_document_id` with a
-- foreign key (ON DELETE SET NULL) after clearing references to documents that no longer exist.
DELETE FROM "documents" WHERE "deleted_at" IS NOT NULL;--> statement-breakpoint
DELETE FROM "customers" WHERE "deleted_at" IS NOT NULL;--> statement-breakpoint
UPDATE "documents" SET "source_document_id" = NULL
WHERE "source_document_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "documents" AS "source" WHERE "source"."id" = "documents"."source_document_id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_source_document_id_documents_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "deleted_at";--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "deleted_at";