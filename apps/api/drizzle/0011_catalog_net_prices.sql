CREATE TABLE "catalog_net_prices" (
	"supplier_id" text NOT NULL,
	"article_no" text NOT NULL,
	"price_cents" bigint NOT NULL,
	"import_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_net_prices_supplier_id_article_no_pk" PRIMARY KEY("supplier_id","article_no")
);
--> statement-breakpoint
ALTER TABLE "catalog_net_prices" ADD CONSTRAINT "catalog_net_prices_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;