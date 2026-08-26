-- inventory_data, sales_data, customer_data, and supplier_data currently have no
-- primary key at all (confirmed via pg_constraint against the live DB). This adds a
-- surrogate BIGSERIAL id + PRIMARY KEY to each, purely additively:
--   - No existing column is touched, renamed, or dropped.
--   - No existing query (all of which filter/join on item/document_no/etc.) changes
--     behavior, since none of them reference an "id" column today.
--   - This only enables correct, unambiguous single-row addressing (update/delete by
--     id) going forward instead of by non-unique text columns like `item`.
-- Wrapped in DO blocks so this is safe to run more than once even without the
-- migration tracker (ADD COLUMN IF NOT EXISTS is native; ADD CONSTRAINT is guarded
-- manually since Postgres has no "ADD CONSTRAINT IF NOT EXISTS").

ALTER TABLE inventory_data ADD COLUMN IF NOT EXISTS id BIGSERIAL;
ALTER TABLE sales_data ADD COLUMN IF NOT EXISTS id BIGSERIAL;
ALTER TABLE customer_data ADD COLUMN IF NOT EXISTS id BIGSERIAL;
ALTER TABLE supplier_data ADD COLUMN IF NOT EXISTS id BIGSERIAL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'inventory_data_pkey'
    ) THEN
        ALTER TABLE inventory_data ADD CONSTRAINT inventory_data_pkey PRIMARY KEY (id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'sales_data_pkey'
    ) THEN
        ALTER TABLE sales_data ADD CONSTRAINT sales_data_pkey PRIMARY KEY (id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'customer_data_pkey'
    ) THEN
        ALTER TABLE customer_data ADD CONSTRAINT customer_data_pkey PRIMARY KEY (id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'supplier_data_pkey'
    ) THEN
        ALTER TABLE supplier_data ADD CONSTRAINT supplier_data_pkey PRIMARY KEY (id);
    END IF;
END $$;
