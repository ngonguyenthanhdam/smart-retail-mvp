-- ZaloPay refunds for cancelled online orders (never for counter/POS sales).
-- Order payment states added: REFUNDING (refund sent to ZaloPay Sandbox), REFUNDED, REFUND_FAILED.
-- REFUND_REQUIRED stays valid for orders cancelled before this migration.
ALTER TABLE customer_orders DROP CONSTRAINT customer_orders_payment_status_check;
ALTER TABLE customer_orders ADD CONSTRAINT customer_orders_payment_status_check CHECK (payment_status IN
  ('UNPAID','PENDING','PAID','REVIEW_REQUIRED','REFUND_REQUIRED','REFUNDING','REFUNDED','REFUND_FAILED'));
ALTER TABLE customer_orders DROP CONSTRAINT customer_orders_cancelled;
ALTER TABLE customer_orders ADD CONSTRAINT customer_orders_cancelled CHECK (
  (status = 'CANCELLED') = (cancelled_at IS NOT NULL)
  AND (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
  AND (payment_status NOT IN ('REFUND_REQUIRED','REFUNDING','REFUNDED','REFUND_FAILED') OR status = 'CANCELLED'));

-- One full refund per verified order payment. m_refund_id is the merchant refund ID of the current
-- attempt; it is stored before ZaloPay is called, so a lost reply is resolved by query_refund.
CREATE TABLE payment_refunds (
  id                 uuid         PRIMARY KEY,
  payment_id         uuid         NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
  customer_order_id  uuid         NOT NULL REFERENCES customer_orders(id) ON DELETE RESTRICT,
  amount             integer      NOT NULL CHECK (amount > 0),
  status             varchar(12)  NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','PROCESSING','SUCCEEDED','FAILED')),
  m_refund_id        varchar(64)  UNIQUE,
  provider_refund_id varchar(40),
  attempts           integer      NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_check         timestamptz  NOT NULL DEFAULT now(),
  last_error         varchar(300),
  reason             varchar(300),
  requested_by       uuid         REFERENCES users(id) ON DELETE RESTRICT,
  created_at         timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now(),
  completed_at       timestamptz,
  CONSTRAINT payment_refunds_processing_id CHECK (status <> 'PROCESSING' OR m_refund_id IS NOT NULL),
  CONSTRAINT payment_refunds_completed CHECK ((status IN ('SUCCEEDED','FAILED')) = (completed_at IS NOT NULL))
);
CREATE INDEX payment_refunds_due_idx ON payment_refunds (status, next_check);
CREATE INDEX payment_refunds_order_idx ON payment_refunds (customer_order_id);
