BEGIN;
-- New configurations use the 5/10 threshold contract. Existing rows keep their stored values.
ALTER TABLE store_products
  ALTER COLUMN min_stock_level SET DEFAULT 5,
  ALTER COLUMN safety_stock SET DEFAULT 10;
ALTER TABLE products
  ALTER COLUMN default_min_stock_level SET DEFAULT 5,
  ALTER COLUMN default_safety_stock SET DEFAULT 10;

-- One reviewed basis per closed Asia/Ho_Chi_Minh month, store and product.
-- The unique key makes restarts, catch-up and parallel workers idempotent.
CREATE TABLE replenishment_monthly_bases (
  id UUID NOT NULL,
  location_id UUID NOT NULL,
  product_id UUID NOT NULL,
  period_start DATE NOT NULL,
  received_quantity DECIMAL(14,4) NOT NULL,
  sold_quantity DECIMAL(14,4) NOT NULL,
  base_quantity DECIMAL(14,4),
  rule VARCHAR(20) NOT NULL,
  receipts_without_date INTEGER NOT NULL DEFAULT 0,
  evaluated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revised_received_quantity DECIMAL(14,4),
  revised_sold_quantity DECIMAL(14,4),
  revised_base_quantity DECIMAL(14,4),
  revised_at TIMESTAMPTZ(6),
  CONSTRAINT replenishment_monthly_bases_pkey PRIMARY KEY (id),
  CONSTRAINT replenishment_monthly_bases_rule_check CHECK (rule IN ('INCREASE', 'DECREASE', 'NO_RECEIPTS')),
  CONSTRAINT replenishment_monthly_bases_period_check CHECK (EXTRACT(DAY FROM period_start) = 1),
  CONSTRAINT replenishment_monthly_bases_quantity_check CHECK (
    received_quantity >= 0 AND sold_quantity >= 0 AND receipts_without_date >= 0
    AND (base_quantity IS NULL OR base_quantity >= 0)
    AND (revised_base_quantity IS NULL OR revised_base_quantity >= 0)),
  CONSTRAINT replenishment_monthly_bases_base_check CHECK ((rule = 'NO_RECEIPTS') = (base_quantity IS NULL))
);
CREATE UNIQUE INDEX replenishment_monthly_bases_period_key
  ON replenishment_monthly_bases(location_id, product_id, period_start);
CREATE INDEX replenishment_monthly_bases_product_id_idx ON replenishment_monthly_bases(product_id);
ALTER TABLE replenishment_monthly_bases
  ADD CONSTRAINT replenishment_monthly_bases_location_id_fkey FOREIGN KEY (location_id)
    REFERENCES locations(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT replenishment_monthly_bases_product_id_fkey FOREIGN KEY (product_id)
    REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Explain each actionable quantity. Legacy rows keep NULL (incoming policy DRAFT_INCLUDED).
ALTER TABLE replenishment_recommendations
  ADD COLUMN monthly_basis_id UUID,
  ADD COLUMN min_stock_snapshot DECIMAL(14,4),
  ADD COLUMN threshold_quantity DECIMAL(14,4),
  ADD COLUMN monthly_remaining_quantity DECIMAL(14,4),
  ADD COLUMN incoming_policy VARCHAR(30);
ALTER TABLE replenishment_recommendations
  ADD CONSTRAINT replenishment_recommendations_monthly_basis_id_fkey FOREIGN KEY (monthly_basis_id)
    REFERENCES replenishment_monthly_bases(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX replenishment_recommendations_monthly_basis_id_idx ON replenishment_recommendations(monthly_basis_id);

-- Legacy pending rows created before 20261115 may have a NULL pending key. Give the current
-- (latest) pending row of each pair the key so the unique index also guards it. No decision,
-- quantity or link is changed; superseded rows remain history.
UPDATE replenishment_recommendations r
SET pending_key = r.location_id::text || '/' || r.product_id::text
FROM (
  SELECT DISTINCT ON (rr.location_id, rr.product_id) rr.id, rr.decision_status
  FROM replenishment_recommendations rr
  LEFT JOIN demand_forecasts f ON f.id = rr.demand_forecast_id
  ORDER BY rr.location_id, rr.product_id, rr.created_at DESC, f.created_at DESC, rr.id DESC
) latest
WHERE r.id = latest.id AND latest.decision_status = 'PENDING' AND r.pending_key IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM replenishment_recommendations other
    WHERE other.pending_key = r.location_id::text || '/' || r.product_id::text);
COMMIT;
