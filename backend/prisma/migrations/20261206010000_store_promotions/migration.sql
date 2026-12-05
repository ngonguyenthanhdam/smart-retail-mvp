BEGIN;
-- Task 02: per-store price promotions decided by the store manager. Additive only: no existing
-- price, sale or order row is changed. The regular store price (store_products.selling_price) is
-- never overwritten; the effective price is the lower of it and a promotion in effect.
CREATE TABLE store_promotions (
  id              uuid          PRIMARY KEY,
  location_id     uuid          NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
  product_id      uuid          NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  promo_price     numeric(14,2) NOT NULL CHECK (promo_price > 0 AND promo_price = trunc(promo_price)),
  starts_at       timestamptz   NOT NULL,
  ends_at         timestamptz   NOT NULL,
  ended_early_at  timestamptz,
  created_by      uuid          NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at      timestamptz   NOT NULL DEFAULT now(),
  updated_at      timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT store_promotions_window CHECK (ends_at > starts_at),
  CONSTRAINT store_promotions_early_end CHECK (ended_early_at IS NULL OR ended_early_at >= starts_at)
);
CREATE INDEX store_promotions_lookup_idx ON store_promotions(location_id, product_id, starts_at, ends_at);

-- An order line remembers whether its locked price came from a promotion (copied to the invoice line).
ALTER TABLE customer_order_items ADD COLUMN promotion_flag boolean NOT NULL DEFAULT false;
COMMIT;
