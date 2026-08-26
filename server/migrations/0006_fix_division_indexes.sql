-- 0003_division_indexes.sql created plain btree indexes, but division_row_filter()
-- (server/agent_hub.py) always wraps the column in LOWER(...) for case-insensitive
-- matching — a plain btree index on the raw column cannot satisfy a LOWER(column)
-- predicate, so every division-scoped query was still doing a full sequential scan
-- (confirmed live via EXPLAIN ANALYZE: Seq Scan, Rows Removed by Filter: 91350).
-- This replaces it with an expression index on LOWER(subsidiary), which the planner
-- can actually use.
--
-- It also drops idx_sales_data_division and idx_leads_data_created_by: sales_data is
-- intentionally permission-gated only (not division-scoped — see the comment above
-- _sw() in server/main.py), and no query anywhere filters leads_data by created_by,
-- so both indexes were pure write overhead with no read ever benefiting from them.
--
-- Migration files already applied (tracked in schema_migrations) are never edited in
-- place, since they may have already run elsewhere — this is a new, additive fix.

DROP INDEX IF EXISTS idx_inventory_data_subsidiary;
CREATE INDEX IF NOT EXISTS idx_inventory_data_subsidiary_lower ON inventory_data (LOWER(subsidiary));

DROP INDEX IF EXISTS idx_sales_data_division;
DROP INDEX IF EXISTS idx_leads_data_created_by;
