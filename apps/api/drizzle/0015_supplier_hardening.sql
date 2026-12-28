ALTER TABLE "datanorm_mailbox" ADD COLUMN "forwarders" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_messages" ADD COLUMN "sender_unknown" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_fetch_runs" ADD COLUMN "interrupted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Mails that were passed over because of their sender are looked at again when the senders or forwarders change.
UPDATE "mailbox_messages" SET "sender_unknown" = true WHERE "action" = 'ignored' AND "supplier_id" IS NULL;--> statement-breakpoint
-- Nothing runs while the server migrates: entries still 'running' were cut off (and would break the unique indexes).
UPDATE "catalog_imports" SET "status" = 'failed', "finished_at" = now(), "errors" = '["Abgebrochen (Server neu gestartet)."]'::jsonb WHERE "status" = 'running';--> statement-breakpoint
UPDATE "supplier_fetch_runs" SET "status" = 'failed', "finished_at" = now(), "message" = 'Abgebrochen (Server neu gestartet).', "interrupted" = true WHERE "status" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_imports_running_idx" ON "catalog_imports" USING btree ("supplier_id") WHERE "catalog_imports"."status" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_fetch_runs_running_idx" ON "supplier_fetch_runs" USING btree ("supplier_id") WHERE "supplier_fetch_runs"."status" = 'running';