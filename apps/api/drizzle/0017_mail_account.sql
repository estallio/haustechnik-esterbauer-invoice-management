CREATE TABLE "document_mails" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"file_id" text NOT NULL,
	"recipients" jsonb NOT NULL,
	"subject" text NOT NULL,
	"status" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"sent_by" text
);
--> statement-breakpoint
CREATE TABLE "mail_account" (
	"id" text PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"password_encrypted" text NOT NULL,
	"smtp_host" text NOT NULL,
	"smtp_port" integer DEFAULT 587 NOT NULL,
	"imap_host" text NOT NULL,
	"imap_port" integer DEFAULT 993 NOT NULL,
	"from_address" text NOT NULL,
	"reply_to" text DEFAULT '' NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_mails" ADD CONSTRAINT "document_mails_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_mails" ADD CONSTRAINT "document_mails_sent_by_user_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_account" ADD CONSTRAINT "mail_account_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_mails_document_id_idx" ON "document_mails" USING btree ("document_id","sent_at");--> statement-breakpoint
ALTER TABLE "datanorm_mailbox" DROP COLUMN "host";--> statement-breakpoint
ALTER TABLE "datanorm_mailbox" DROP COLUMN "port";--> statement-breakpoint
ALTER TABLE "datanorm_mailbox" DROP COLUMN "secure";--> statement-breakpoint
ALTER TABLE "datanorm_mailbox" DROP COLUMN "username";--> statement-breakpoint
ALTER TABLE "datanorm_mailbox" DROP COLUMN "password_encrypted";