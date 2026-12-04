-- Reverses 0095 (the ledger closes when an account is deleted). Run by hand, then remove the 0095 row
-- from drizzle.__drizzle_migrations. Closure entries already written stay: the ledger is append-only,
-- and they are what keeps a deleted organization's entries at zero. The enum value 'closure' stays
-- too: Postgres cannot drop one, and 0095 adds it with IF NOT EXISTS, so it applies again.
DROP TRIGGER "credit_account_close_trigger" ON "public"."credit_account";
DROP FUNCTION "public"."close_credit_account"();
