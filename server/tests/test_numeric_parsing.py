"""
Regression tests for the numeric-parsing sign-stripping bug: the old
REGEXP_REPLACE(col,'[^0-9.]','','g') pattern (and three duplicate Python
_parse_float functions) stripped the minus sign along with thousands separators,
silently turning negative values (e.g. refunds/adjustments) positive.

safe_numeric() (Postgres function, server/migrations/0007_safe_numeric_function.sql)
and parse_float() (server/db.py) replace every one of those call sites.
"""
import pytest

from db import parse_float


def test_llm_requires_model_and_reports_provider_failure(monkeypatch):
    import db

    monkeypatch.delenv("LLM_MODEL", raising=False)
    with pytest.raises(RuntimeError, match="LLM_MODEL must be set"):
        db.get_llm_model()

    monkeypatch.setenv("LLM_MODEL", "openai/test-model")
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")

    def failed_completion(**kwargs):
        raise ConnectionError("provider connection failed")

    monkeypatch.setattr(db, "completion", failed_completion)
    with pytest.raises(RuntimeError, match="LLM model call failed"):
        db.get_openai().chat.completions.create(messages=[])


# ── Python: parse_float() ────────────────────────────────────────────────────

@pytest.mark.parametrize(
    "raw,expected",
    [
        ("-2,830.00", -2830.00),
        ("1,00,248.75", 100248.75),  # Indian-style digit grouping
        ("-8.41733E-07", -8.41733e-07),
        ("10,074,327.99048404", 10074327.99048404),
        ("", 0.0),
        (None, 0.0),
        ("N/A", 0.0),
        (42, 42.0),
        (-3.5, -3.5),
        (True, 0.0),  # bool is not a number here, falls back to default
    ],
)
def test_parse_float_preserves_sign_and_handles_noise(raw, expected):
    assert parse_float(raw) == pytest.approx(expected)


def test_parse_float_custom_default():
    assert parse_float("garbage", default=-1.0) == -1.0
    assert parse_float(None, default=7.0) == 7.0


# ── SQL: safe_numeric() ───────────────────────────────────────────────────────

@pytest.mark.parametrize(
    "raw,expected",
    [
        ("-2,830.00", -2830.00),
        ("1,00,248.75", 100248.75),
        ("-8.41733E-07", -8.41733e-07),
        ("10,074,327.99048404", 10074327.99048404),
    ],
)
def test_safe_numeric_preserves_sign_and_handles_noise(db_module, raw, expected):
    rows = db_module.run_query("SELECT safe_numeric(%s) AS value", [raw])
    assert float(rows[0]["value"]) == pytest.approx(expected)


def test_safe_numeric_returns_null_for_blank_or_garbage(db_module):
    rows = db_module.run_query(
        "SELECT safe_numeric(NULL) AS a, safe_numeric('') AS b, safe_numeric('N/A') AS c"
    )
    row = rows[0]
    assert row["a"] is None
    assert row["b"] is None
    assert row["c"] is None
