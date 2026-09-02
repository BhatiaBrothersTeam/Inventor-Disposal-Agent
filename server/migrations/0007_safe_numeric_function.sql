-- The numeric-parsing pattern used everywhere in this app
-- (REGEXP_REPLACE(col,'[^0-9.]','','g') then CAST ... AS NUMERIC) strips the minus sign
-- along with thousands separators and currency symbols, silently turning negative values
-- positive. Confirmed against live data: sales_data.amount has ~76,000 rows in formats
-- like "-2,830.00" (refunds/adjustments) that were being counted as +2,830.00 in every
-- dashboard/KPI total. It also mishandles scientific notation (inventory_data.total_cost
-- has 23 rows like "-8.41733E-07").
--
-- safe_numeric() keeps every character Postgres's own NUMERIC literal parser already
-- understands (digits, a decimal point, and +/- signs wherever they legitimately appear —
-- a leading sign or an exponent sign) and strips only the actual noise (commas, currency
-- symbols, spaces). The cast is attempted after cleaning; anything still unparseable
-- (garbage text, multiple decimal points, etc.) returns NULL rather than erroring, matching
-- how callers already treat missing/invalid data via COALESCE(...,'0'-or-similar).

CREATE OR REPLACE FUNCTION safe_numeric(input TEXT) RETURNS NUMERIC AS $$
DECLARE
    cleaned TEXT;
BEGIN
    IF input IS NULL THEN
        RETURN NULL;
    END IF;
    cleaned := REGEXP_REPLACE(BTRIM(input), '[^0-9.eE+-]', '', 'g');
    IF cleaned = '' OR cleaned !~ '[0-9]' THEN
        RETURN NULL;
    END IF;
    RETURN cleaned::NUMERIC;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE;
