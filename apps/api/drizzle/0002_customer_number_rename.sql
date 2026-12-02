-- Customer snapshot: printed customer number `customer.customerId` -> `customer.customerNumber`.
UPDATE "documents"
SET "customer" = ("customer" - 'customerId') || jsonb_build_object('customerNumber', "customer"->'customerId')
WHERE "customer" ? 'customerId';
