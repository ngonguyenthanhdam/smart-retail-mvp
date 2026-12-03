BEGIN;
-- Prompt 03: customer accounts, store orders (pickup/delivery), order-owned stock holds and
-- order-channel wallet payments. Additive only; POS rows keep their constraints.

INSERT INTO roles (code, name) VALUES ('CUSTOMER', 'Customer') ON CONFLICT (code) DO NOTHING;

CREATE TABLE customer_orders (
  id                  uuid PRIMARY KEY,
  order_number        varchar(30)  NOT NULL UNIQUE,
  request_id          uuid         NOT NULL UNIQUE,
  request_hash        char(64)     NOT NULL,
  customer_id         uuid         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  location_id         uuid         NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
  fulfillment_method  varchar(10)  NOT NULL CHECK (fulfillment_method IN ('PICKUP','DELIVERY')),
  payment_method      varchar(10)  NOT NULL CHECK (payment_method IN ('CASH','ZALOPAY')),
  status              varchar(12)  NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','COMPLETED','CANCELLED')),
  fulfillment_status  varchar(20)  NOT NULL DEFAULT 'PLACED'
    CHECK (fulfillment_status IN ('PLACED','CONFIRMED','READY','OUT_FOR_DELIVERY','DELIVERY_FAILED','HANDED_OVER')),
  payment_status      varchar(20)  NOT NULL DEFAULT 'UNPAID'
    CHECK (payment_status IN ('UNPAID','PENDING','PAID','REVIEW_REQUIRED','REFUND_REQUIRED')),
  subtotal            numeric(14,2) NOT NULL CHECK (subtotal > 0),
  total_amount        numeric(14,2) NOT NULL CHECK (total_amount > 0),
  contact_name        varchar(150),
  contact_phone       varchar(20),
  delivery_address    varchar(300),
  note                varchar(300),
  hold_expires_at     timestamptz,
  cancel_requested_at timestamptz,
  cancel_request_reason varchar(300),
  cancel_reason       varchar(300),
  cancelled_by        uuid REFERENCES users(id) ON DELETE RESTRICT,
  cancelled_at        timestamptz,
  cash_collected_by   uuid REFERENCES users(id) ON DELETE RESTRICT,
  cash_collected_at   timestamptz,
  handed_over_by      uuid REFERENCES users(id) ON DELETE RESTRICT,
  handed_over_at      timestamptz,
  sale_id             uuid UNIQUE REFERENCES sales(id) ON DELETE RESTRICT,
  version             integer      NOT NULL DEFAULT 0,
  created_at          timestamptz  NOT NULL DEFAULT now(),
  updated_at          timestamptz  NOT NULL DEFAULT now(),
  -- Delivery keeps contact data; pickup keeps none of it.
  CONSTRAINT customer_orders_delivery_contact CHECK (
    (fulfillment_method = 'DELIVERY' AND contact_name IS NOT NULL AND contact_phone IS NOT NULL AND delivery_address IS NOT NULL)
    OR (fulfillment_method = 'PICKUP' AND contact_phone IS NULL AND delivery_address IS NULL)),
  CONSTRAINT customer_orders_channel_steps CHECK (
    (fulfillment_method = 'PICKUP' AND fulfillment_status NOT IN ('OUT_FOR_DELIVERY','DELIVERY_FAILED'))
    OR (fulfillment_method = 'DELIVERY' AND fulfillment_status <> 'READY')),
  -- Cash is either still due or collected by an internal user; wallet states belong to ZaloPay.
  CONSTRAINT customer_orders_cash_state CHECK (
    payment_method <> 'CASH' OR (payment_status IN ('UNPAID','PAID')
      AND ((payment_status = 'PAID') = (cash_collected_by IS NOT NULL AND cash_collected_at IS NOT NULL)))),
  CONSTRAINT customer_orders_wallet_cash CHECK (payment_method <> 'ZALOPAY' OR cash_collected_by IS NULL),
  -- Completion needs the handover, the money and exactly one sale.
  CONSTRAINT customer_orders_completed CHECK (
    (status = 'COMPLETED') = (sale_id IS NOT NULL)
    AND (status <> 'COMPLETED' OR (fulfillment_status = 'HANDED_OVER' AND payment_status = 'PAID'
      AND handed_over_by IS NOT NULL AND handed_over_at IS NOT NULL))
    AND (fulfillment_status <> 'HANDED_OVER' OR status = 'COMPLETED')),
  CONSTRAINT customer_orders_cancelled CHECK (
    (status = 'CANCELLED') = (cancelled_at IS NOT NULL)
    AND (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
    AND (payment_status <> 'REFUND_REQUIRED' OR status = 'CANCELLED'))
);
CREATE INDEX customer_orders_customer_idx ON customer_orders(customer_id, created_at DESC);
CREATE INDEX customer_orders_location_idx ON customer_orders(location_id, status, created_at DESC);
CREATE INDEX customer_orders_hold_expiry_idx ON customer_orders(hold_expires_at) WHERE status = 'OPEN' AND hold_expires_at IS NOT NULL;

CREATE TABLE customer_order_items (
  id            uuid PRIMARY KEY,
  order_id      uuid NOT NULL REFERENCES customer_orders(id) ON DELETE RESTRICT,
  product_id    uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name  varchar(255) NOT NULL,
  unit_name     varchar(100),
  quantity      numeric(14,4) NOT NULL CHECK (quantity > 0),
  unit_price    numeric(14,2) NOT NULL CHECK (unit_price > 0),
  line_total    numeric(14,2) NOT NULL CHECK (line_total > 0),
  UNIQUE (order_id, product_id)
);

-- The single owner of stock held for a customer order (cash or prepaid). Captured once at handover.
CREATE TABLE customer_order_holds (
  order_id  uuid NOT NULL REFERENCES customer_orders(id) ON DELETE CASCADE,
  lot_id    uuid NOT NULL REFERENCES inventory_lots(id) ON DELETE RESTRICT,
  quantity  numeric(14,4) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, lot_id)
);
CREATE INDEX customer_order_holds_lot_idx ON customer_order_holds(lot_id);

CREATE TABLE customer_order_events (
  id          uuid PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES customer_orders(id) ON DELETE RESTRICT,
  actor_id    uuid REFERENCES users(id) ON DELETE RESTRICT,
  action      varchar(40) NOT NULL,
  from_state  varchar(80),
  to_state    varchar(80),
  detail      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_order_events_order_idx ON customer_order_events(order_id, created_at);

-- Wallet payments of the order channel. user_id stays the person who requested the wallet QR.
ALTER TABLE payments ADD COLUMN customer_order_id uuid REFERENCES customer_orders(id) ON DELETE RESTRICT;
CREATE INDEX payments_customer_order_idx ON payments(customer_order_id) WHERE customer_order_id IS NOT NULL;
-- POS keeps the original rule (PAID requires the sale). An order payment may be PAID before handover.
ALTER TABLE payments DROP CONSTRAINT payments_check,
  ADD CONSTRAINT payments_check CHECK (status <> 'PAID' OR (paid_at IS NOT NULL AND trans_id IS NOT NULL
    AND (sale_id IS NOT NULL OR customer_order_id IS NOT NULL)));
-- An order-channel QR must not lock the requester as a POS register.
DROP INDEX payments_open_register;
CREATE UNIQUE INDEX payments_open_register ON payments(user_id)
  WHERE provider <> 'MOMO' AND status IN ('CREATING','PENDING','VERIFYING','REVIEW_REQUIRED') AND paid_at IS NULL
    AND customer_order_id IS NULL;
CREATE UNIQUE INDEX payments_open_order ON payments(customer_order_id)
  WHERE customer_order_id IS NOT NULL AND status IN ('CREATING','PENDING','VERIFYING','REVIEW_REQUIRED') AND paid_at IS NULL;
-- At most one verified receipt per order.
CREATE UNIQUE INDEX payments_paid_order ON payments(customer_order_id)
  WHERE customer_order_id IS NOT NULL AND paid_at IS NOT NULL;
-- An order payment never reserves stock itself: the order owns the hold.
COMMIT;
