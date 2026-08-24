-- Core business data tables. These already exist with real data in every environment
-- this app has been run against so far; this file only exists so a FRESH environment
-- (a clean Postgres instance) can be bootstrapped without a separate manual ETL step.
-- All statements are additive (CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS)
-- and match the live column set exactly, so this is a no-op against an existing DB.

CREATE TABLE IF NOT EXISTS inventory_data (
    location                        TEXT,
    agency_brand                    TEXT,
    item                            TEXT,
    display_name                    TEXT,
    primary_units_type              TEXT,
    primary_stock_unit              TEXT,
    status                          TEXT,
    sum_on_hand                     TEXT,
    avg_cost                        TEXT,
    total_cost                      TEXT,
    subsidiary                      TEXT,
    product_category                TEXT,
    product_segment                 TEXT,
    inventory_number                TEXT,
    business_division               TEXT,
    business_division_no_hierarchy  TEXT
);

CREATE TABLE IF NOT EXISTS sales_data (
    sales_date        TEXT,
    sales_month       TEXT,
    transaction_type  TEXT,
    document_no       TEXT,
    amount            TEXT,
    salesperson       TEXT,
    item              TEXT,
    qty               TEXT,
    division          TEXT,
    item_memo         TEXT,
    brand             TEXT
);

CREATE TABLE IF NOT EXISTS customer_data (
    customer_id           TEXT,
    customer_name         TEXT,
    email                 TEXT,
    phone                 TEXT,
    office_phone          TEXT,
    fax                   TEXT,
    primary_contact       TEXT,
    alt_email             TEXT,
    old_erp_code          TEXT,
    outlet_classification TEXT
);

CREATE TABLE IF NOT EXISTS supplier_data (
    supplier_name   TEXT,
    supplier_email  TEXT,
    supplier_phone  TEXT,
    office_phone    TEXT,
    fax             TEXT,
    old_erp_code    TEXT
);

CREATE TABLE IF NOT EXISTS tpc_leads (
    lead_id                INTEGER PRIMARY KEY,
    company_name           TEXT NOT NULL,
    contact_person         TEXT,
    email                  TEXT,
    email_alternate        TEXT,
    phone                  TEXT,
    phone_alternate        TEXT,
    whatsapp               TEXT,
    website                TEXT,
    linkedin_url           TEXT,
    city                   TEXT,
    country                TEXT,
    sector_industry        TEXT,
    product_category       TEXT,
    product_fit_use_case   TEXT,
    business_type          TEXT
);

-- Backs the "Add Lead" (opportunity tracking) form — previously defined in the
-- frontend but never wired to a backend endpoint or this table.
CREATE TABLE IF NOT EXISTS leads_data (
    id          SERIAL PRIMARY KEY,
    lead_id     VARCHAR(80) NOT NULL UNIQUE,
    source      VARCHAR(160) NOT NULL,
    amount      VARCHAR(80) NOT NULL DEFAULT '',
    status      VARCHAR(40) NOT NULL,
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMP DEFAULT NOW(),
    updated_at  TIMESTAMP DEFAULT NOW()
);

-- Backs the Execution Agent's "Continuous Learning DB" concept described in its
-- system prompt — previously never written to by any code path.
CREATE TABLE IF NOT EXISTS learning_performance (
    id                 SERIAL PRIMARY KEY,
    sku                VARCHAR(200),
    strategy           VARCHAR(120),
    marketplace        VARCHAR(160),
    discount_applied   NUMERIC,
    result             VARCHAR(80),
    notes              TEXT,
    logged_at          TIMESTAMP DEFAULT NOW()
);
