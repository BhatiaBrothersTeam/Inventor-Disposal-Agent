-- Indexes for the division/subsidiary columns that RBAC scoping now filters on.
-- Without these, the new WHERE-clause scoping added to /api/inventory, /api/sales,
-- /api/dashboard*, and /api/notifications would force sequential scans over
-- inventory_data (91K+ rows) and sales_data (698K+ rows) on every request.

CREATE INDEX IF NOT EXISTS idx_inventory_data_subsidiary ON inventory_data(subsidiary);
CREATE INDEX IF NOT EXISTS idx_sales_data_division ON sales_data(division);
CREATE INDEX IF NOT EXISTS idx_leads_data_created_by ON leads_data(created_by);
