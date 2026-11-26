-- Preserve every existing decision, purchase and stock record. No data rewrite.
ALTER TABLE replenishment_recommendations ALTER COLUMN demand_forecast_id DROP NOT NULL;
ALTER TABLE replenishment_recommendations DROP CONSTRAINT IF EXISTS replenishment_recommendations_demand_forecast_id_key;
DROP INDEX IF EXISTS replenishment_recommendations_demand_forecast_id_key;
ALTER TABLE replenishment_recommendations
  ADD COLUMN source VARCHAR(30) NOT NULL DEFAULT 'FORECAST',
  ADD COLUMN pending_key VARCHAR(100),
  ADD COLUMN evaluation_key VARCHAR(150),
  ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN hidden_at TIMESTAMPTZ;
-- Legacy pending rows remain intact. Evaluation reuses them before creating a new row.
CREATE UNIQUE INDEX replenishment_recommendations_pending_key_key ON replenishment_recommendations(pending_key);
CREATE UNIQUE INDEX replenishment_recommendations_evaluation_key_key ON replenishment_recommendations(evaluation_key);
CREATE INDEX replenishment_recommendations_demand_forecast_id_idx ON replenishment_recommendations(demand_forecast_id);
ALTER TABLE replenishment_recommendations ADD CONSTRAINT recommendation_pending_key_state
  CHECK (pending_key IS NULL OR decision_status = 'PENDING');
ALTER TABLE purchase_order_items ADD COLUMN cost_pending BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE expenses ADD COLUMN archived_at TIMESTAMPTZ;
