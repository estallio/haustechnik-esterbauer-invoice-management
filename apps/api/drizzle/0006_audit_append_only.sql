-- Audit log is append-only: UPDATE, DELETE and TRUNCATE are rejected (legal traceability of exports, renumbering
-- and deletion of exported documents). Only INSERT is allowed.
CREATE OR REPLACE FUNCTION "audit_log_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% not allowed)', TG_OP;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "audit_log_no_update_delete" BEFORE UPDATE OR DELETE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION "audit_log_append_only"();
--> statement-breakpoint
CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_log_append_only"();
--> statement-breakpoint
-- Numbers of documents exported before this migration are consumed (never reissued).
INSERT INTO "issued_numbers" ("type", "number", "document_id", "issued_at")
  SELECT "type", "number", "id", "exported_at" FROM "documents"
  WHERE "exported_at" IS NOT NULL AND "number" IS NOT NULL
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Existing installations: the oldest user becomes admin (new installations: the first sign-up / `user:create`).
UPDATE "user" SET "role" = 'admin'
  WHERE "id" = (SELECT "id" FROM "user" ORDER BY "created_at", "id" LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM "user" WHERE "role" = 'admin');
