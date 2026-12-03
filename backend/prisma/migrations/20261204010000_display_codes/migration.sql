BEGIN;
-- Prompt 05: short, immutable display codes HD0001 (sales) and PN0001 (purchase orders), separate from
-- the original invoice/order numbers (kept unchanged) and from the page row number (STT).
-- Inserts wait while existing rows are numbered, so no row is missed or numbered twice.
LOCK TABLE sales, purchase_orders IN SHARE ROW EXCLUSIVE MODE;

-- Prefix + at least 4 digits; never truncates past 9999 (HD12345). Gaps are allowed.
CREATE FUNCTION rs_display_code(prefix text, n bigint) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT prefix || lpad(n::text, greatest(4, length(n::text)), '0') $$;

CREATE SEQUENCE sale_display_seq AS bigint MINVALUE 1 START 1;
CREATE SEQUENCE purchase_display_seq AS bigint MINVALUE 1 START 1;
ALTER TABLE sales ADD COLUMN display_code varchar(20);
ALTER TABLE purchase_orders ADD COLUMN display_code varchar(20);

-- Deterministic backfill: business time, then creation time, then id.
WITH numbered AS (SELECT id, row_number() OVER (ORDER BY sold_at, created_at, id) AS n FROM sales)
UPDATE sales s SET display_code = rs_display_code('HD', numbered.n) FROM numbered WHERE numbered.id = s.id;
WITH numbered AS (SELECT id, row_number() OVER (ORDER BY ordered_at, created_at, id) AS n FROM purchase_orders)
UPDATE purchase_orders p SET display_code = rs_display_code('PN', numbered.n) FROM numbered WHERE numbered.id = p.id;

-- New numbers continue after the highest one assigned.
SELECT setval('sale_display_seq', greatest((SELECT count(*) FROM sales), 1), (SELECT count(*) FROM sales) > 0);
SELECT setval('purchase_display_seq', greatest((SELECT count(*) FROM purchase_orders), 1), (SELECT count(*) FROM purchase_orders) > 0);

-- Every insert path (API, POS, wallet, customer handover, seed, demo restore, raw SQL) gets a code from the database.
ALTER TABLE sales
  ALTER COLUMN display_code SET DEFAULT rs_display_code('HD', nextval('sale_display_seq')),
  ALTER COLUMN display_code SET NOT NULL,
  ADD CONSTRAINT sales_display_code_format CHECK (display_code ~ '^HD[0-9]{4,}$');
ALTER TABLE purchase_orders
  ALTER COLUMN display_code SET DEFAULT rs_display_code('PN', nextval('purchase_display_seq')),
  ALTER COLUMN display_code SET NOT NULL,
  ADD CONSTRAINT purchase_orders_display_code_format CHECK (display_code ~ '^PN[0-9]{4,}$');
ALTER SEQUENCE sale_display_seq OWNED BY sales.display_code;
ALTER SEQUENCE purchase_display_seq OWNED BY purchase_orders.display_code;
CREATE UNIQUE INDEX sales_display_code_key ON sales(display_code);
CREATE UNIQUE INDEX purchase_orders_display_code_key ON purchase_orders(display_code);
COMMIT;
