CREATE TABLE "catalog_articles" (
	"supplier_id" text NOT NULL,
	"article_no" text NOT NULL,
	"short_text1" text DEFAULT '' NOT NULL,
	"short_text2" text DEFAULT '' NOT NULL,
	"extra_text" text DEFAULT '' NOT NULL,
	"long_text_key" text DEFAULT '' NOT NULL,
	"unit" text DEFAULT '' NOT NULL,
	"price_cents" bigint DEFAULT 0 NOT NULL,
	"price_unit" integer DEFAULT 1 NOT NULL,
	"price_kind" text DEFAULT 'list' NOT NULL,
	"discount_group" text DEFAULT '' NOT NULL,
	"main_group" text DEFAULT '' NOT NULL,
	"product_group" text DEFAULT '' NOT NULL,
	"matchcode" text DEFAULT '' NOT NULL,
	"ean" text,
	"promo" jsonb,
	"search_text" text GENERATED ALWAYS AS (lower(article_no || ' ' || short_text1 || ' ' || short_text2 || ' ' || matchcode || ' ' || coalesce(ean, ''))) STORED NOT NULL,
	"import_id" text,
	"deleted_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_articles_supplier_id_article_no_pk" PRIMARY KEY("supplier_id","article_no")
);
--> statement-breakpoint
CREATE TABLE "catalog_groups" (
	"supplier_id" text NOT NULL,
	"main_group" text NOT NULL,
	"group" text DEFAULT '' NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "catalog_groups_supplier_id_main_group_group_pk" PRIMARY KEY("supplier_id","main_group","group")
);
--> statement-breakpoint
CREATE TABLE "catalog_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"supplier_id" text NOT NULL,
	"file_name" text NOT NULL,
	"mode" text,
	"status" text DEFAULT 'running' NOT NULL,
	"catalog_date" date,
	"info" text DEFAULT '' NOT NULL,
	"stats" jsonb,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "catalog_texts" (
	"supplier_id" text NOT NULL,
	"text_key" text NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "catalog_texts_supplier_id_text_key_pk" PRIMARY KEY("supplier_id","text_key")
);
--> statement-breakpoint
CREATE TABLE "supplier_discount_groups" (
	"supplier_id" text NOT NULL,
	"discount_group" text NOT NULL,
	"percent" numeric(5, 2) NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_discount_groups_supplier_id_discount_group_pk" PRIMARY KEY("supplier_id","discount_group")
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "catalog_articles" ADD CONSTRAINT "catalog_articles_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_groups" ADD CONSTRAINT "catalog_groups_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_imports" ADD CONSTRAINT "catalog_imports_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_imports" ADD CONSTRAINT "catalog_imports_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_texts" ADD CONSTRAINT "catalog_texts_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_discount_groups" ADD CONSTRAINT "supplier_discount_groups_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_articles_ean_idx" ON "catalog_articles" USING btree ("ean");--> statement-breakpoint
CREATE INDEX "catalog_articles_import_idx" ON "catalog_articles" USING btree ("supplier_id","import_id");--> statement-breakpoint
CREATE INDEX "catalog_imports_supplier_idx" ON "catalog_imports" USING btree ("supplier_id","started_at");--> statement-breakpoint
-- Fast "contains" search over 3–4 million articles: trigram index, only where pg_trgm is available
-- (postgres:17 ships it; PGlite in tests does not load it – the search then works without the index).
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS "catalog_articles_search_trgm_idx" ON "catalog_articles" USING gin ("search_text" gin_trgm_ops);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm not available – catalog search without trigram index (%).', SQLERRM;
END
$$;
