-- Task 01: optional contact phone on accounts (customer profile and checkout prefill).
-- Additive and nullable: existing accounts keep signing in and can add a phone later.
ALTER TABLE users ADD COLUMN phone varchar(20);
