-- Soft delete of purchase orders: a deleted order is only hidden from the purchase screens.
-- Stock, lots, reports, forecasts and alerts keep using its data unchanged.
ALTER TABLE "purchase_orders" ADD COLUMN "deleted_at" TIMESTAMPTZ(6);
-- Only received or cancelled orders can be hidden; a draft must be cancelled first.
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_deleted_status_check"
  CHECK ("deleted_at" IS NULL OR "status" IN ('RECEIVED', 'CANCELLED'));
