-- Sign-in is by e-mail code only: remove the stored password hashes.
DELETE FROM "account" WHERE "provider_id" = 'credential';
