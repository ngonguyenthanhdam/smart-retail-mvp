ALTER TABLE import_jobs DROP CONSTRAINT import_jobs_type_check,
  ADD CONSTRAINT import_jobs_type_check CHECK (import_type IN ('PRODUCT','SALE','INVENTORY','PURCHASE','EXPENSE','STORE','STORE_PRODUCT')),
  ADD COLUMN result_counts jsonb,
  ADD COLUMN scope_location_id uuid REFERENCES locations(id) ON DELETE RESTRICT;
ALTER TABLE expenses ADD COLUMN import_reference varchar(100);
CREATE UNIQUE INDEX expenses_import_reference_key ON expenses(import_reference);
