BEGIN;

-- Keep existing IDs, receipts and unsettled stock reservations linked in place.
ALTER TABLE momo_payments RENAME TO payments;
ALTER TABLE payments ADD COLUMN provider varchar(10) NOT NULL DEFAULT 'MOMO';
ALTER TABLE payments ALTER COLUMN provider DROP DEFAULT,
    ALTER COLUMN partner_code DROP NOT NULL,
    ALTER COLUMN ipn_url DROP NOT NULL,
    ALTER COLUMN redirect_url DROP NOT NULL,
    DROP CONSTRAINT momo_payments_amount_check,
    ADD CONSTRAINT payments_amount_check CHECK (amount > 0),
    DROP CONSTRAINT momo_payments_trans_id_key,
    ADD CONSTRAINT payments_provider_trans_id_key UNIQUE (provider, trans_id);
ALTER TABLE sales DROP CONSTRAINT sales_payment_method_check,
    ADD CONSTRAINT sales_payment_method_check CHECK (payment_method IN ('CASH','MOMO','ZALOPAY'));

ALTER TABLE payments RENAME CONSTRAINT momo_payments_pkey TO payments_pkey;
ALTER TABLE payments RENAME CONSTRAINT momo_payments_request_id_key TO payments_request_id_key;
ALTER TABLE payments RENAME CONSTRAINT momo_payments_sale_id_key TO payments_sale_id_key;
ALTER TABLE payments RENAME CONSTRAINT momo_payments_location_id_fkey TO payments_location_id_fkey;
ALTER TABLE payments RENAME CONSTRAINT momo_payments_user_id_fkey TO payments_user_id_fkey;
ALTER TABLE payments RENAME CONSTRAINT momo_payments_sale_id_fkey TO payments_sale_id_fkey;
ALTER TABLE payments RENAME CONSTRAINT momo_payments_status_check TO payments_status_check;
ALTER TABLE payments RENAME CONSTRAINT momo_payments_check TO payments_check;
ALTER INDEX momo_payments_status_next_check_idx RENAME TO payments_status_next_check_idx;
DROP INDEX momo_open_register;
CREATE UNIQUE INDEX payments_open_register ON payments(user_id)
    WHERE provider <> 'MOMO' AND status IN ('CREATING','PENDING','VERIFYING','REVIEW_REQUIRED') AND paid_at IS NULL;
COMMIT;
