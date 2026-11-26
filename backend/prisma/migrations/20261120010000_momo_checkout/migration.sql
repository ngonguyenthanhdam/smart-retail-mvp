BEGIN;
ALTER TABLE sales ADD COLUMN payment_method varchar(10)
  CHECK (payment_method IN ('CASH','MOMO'));
CREATE TABLE momo_payments (
  id uuid PRIMARY KEY, request_id uuid NOT NULL UNIQUE, request_hash char(64) NOT NULL,
  partner_code text NOT NULL, location_id uuid NOT NULL REFERENCES locations(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount integer NOT NULL CHECK (amount BETWEEN 1000 AND 50000000), snapshot jsonb NOT NULL,
  ipn_url text NOT NULL, redirect_url text NOT NULL, qr_data text,
  status varchar(20) NOT NULL DEFAULT 'CREATING' CHECK (status IN
    ('CREATING','PENDING','VERIFYING','REVIEW_REQUIRED','PAID','FAILED','CANCELLED','EXPIRED')),
  result_code integer, trans_id text UNIQUE, paid_at timestamptz(6),
  sale_id uuid UNIQUE REFERENCES sales(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(6) NOT NULL DEFAULT now(), updated_at timestamptz(6) NOT NULL,
  next_check timestamptz(6) NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0,
  CHECK (status <> 'PAID' OR (sale_id IS NOT NULL AND paid_at IS NOT NULL AND trans_id IS NOT NULL))
);
CREATE INDEX momo_payments_status_next_check_idx ON momo_payments(status,next_check);
CREATE UNIQUE INDEX momo_open_register ON momo_payments(user_id)
  WHERE status IN ('CREATING','PENDING','VERIFYING','REVIEW_REQUIRED') AND paid_at IS NULL;
CREATE TABLE payment_reservations (
  payment_id uuid NOT NULL REFERENCES momo_payments(id) ON DELETE CASCADE ON UPDATE CASCADE,
  lot_id uuid NOT NULL REFERENCES inventory_lots(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  quantity numeric(14,4) NOT NULL CHECK (quantity > 0), PRIMARY KEY (payment_id,lot_id)
);
CREATE INDEX payment_reservations_lot_id_idx ON payment_reservations(lot_id);
COMMIT;
