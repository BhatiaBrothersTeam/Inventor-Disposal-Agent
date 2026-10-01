import json
import logging
import os
import re
from pathlib import Path
from typing import Any, Optional

from litellm import completion
from psycopg2 import InterfaceError, OperationalError, pool
from psycopg2.extras import RealDictCursor

_db_pool: Optional[pool.ThreadedConnectionPool] = None
_llm_client: Optional["LiteLLMClient"] = None
logger = logging.getLogger(__name__)


class DatabaseUnavailableError(RuntimeError):
    pass


def _require_env(name: str) -> str:
    value = (os.getenv(name) or "").strip()
    if not value:
        raise RuntimeError(
            f"{name} is not set. Add it to server/.env or your environment variables."
        )
    return value


def _first_env(*names: str) -> str:
    for name in names:
        value = (os.getenv(name) or "").strip()
        if value:
            return value
    raise RuntimeError(
        f"None of {', '.join(names)} are set. Add one to server/.env or your environment variables."
    )


def init_db() -> None:
    global _db_pool
    if _db_pool is not None:
        return
    db_user = _first_env("DB_USER", "POSTGRES_USER", "PGUSER")
    db_host = _first_env("DB_HOST", "POSTGRES_HOST", "PGHOST")
    db_name = _first_env("DB_NAME", "POSTGRES_DB", "PGDATABASE")
    db_password = _first_env("DB_PASSWORD", "POSTGRES_PASSWORD", "PGPASSWORD")
    try:
        _db_pool = pool.ThreadedConnectionPool(
            minconn=1,
            maxconn=10,
            user=db_user,
            host=db_host,
            database=db_name,
            password=db_password,
            port=int(os.getenv("DB_PORT", "5432")),
        )
    except (OperationalError, InterfaceError) as exc:
        _db_pool = None
        raise DatabaseUnavailableError(
            "Database connection is unavailable. Check PostgreSQL availability and database credentials in server/.env."
        ) from exc


def close_db() -> None:
    global _db_pool
    if _db_pool is not None:
        _db_pool.closeall()
        _db_pool = None


def run_query(sql: str, params: Optional[list[Any]] = None, fetch: bool = True) -> list[dict[str, Any]]:
    global _db_pool
    if _db_pool is None:
        init_db()
    if _db_pool is None:
        raise DatabaseUnavailableError("Database connection pool is not initialized.")

    conn = None
    close_connection = False
    try:
        conn = _db_pool.getconn()
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, params or [])
            rows = cur.fetchall() if fetch else []
            conn.commit()
            return [dict(r) for r in rows]
    except (OperationalError, InterfaceError) as exc:
        close_connection = True
        if conn is not None:
            conn.rollback()
        raise DatabaseUnavailableError(
            "Database request failed. Check PostgreSQL availability and database credentials in server/.env."
        ) from exc
    finally:
        if conn is not None and _db_pool is not None:
            _db_pool.putconn(conn, close=close_connection)


_MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def run_migrations() -> list[str]:
    """Apply every not-yet-applied .sql file in server/migrations, in filename order.

    Idempotent: each file's own SQL is written to be safe to re-run, and a
    schema_migrations table additionally ensures each file only runs once.
    Returns the list of filenames that were newly applied (empty on a no-op run).
    """
    run_query(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            filename    TEXT PRIMARY KEY,
            applied_at  TIMESTAMP DEFAULT NOW()
        )
        """,
        fetch=False,
    )
    applied = {row["filename"] for row in run_query("SELECT filename FROM schema_migrations")}

    newly_applied: list[str] = []
    for path in sorted(_MIGRATIONS_DIR.glob("*.sql")):
        if path.name in applied:
            continue
        sql = path.read_text(encoding="utf-8")
        run_query(sql, fetch=False)
        run_query(
            "INSERT INTO schema_migrations (filename) VALUES (%s)",
            [path.name],
            fetch=False,
        )
        newly_applied.append(path.name)
        logger.info("Applied migration: %s", path.name)
    return newly_applied


def _normalize_llm_model(model: str) -> str:
    """Allow shorthand model names in .env by adding a provider prefix for LiteLLM."""
    value = (model or "").strip()
    if not value:
        return value
    if "/" in value:
        return value

    lower_value = value.lower()
    if "claude" in lower_value:
        return f"anthropic/{value}"
    if lower_value.startswith("gpt") or "openai" in lower_value:
        return f"openai/{value}"
    return value


def get_llm_model() -> str:
    model = _normalize_llm_model(os.getenv("LLM_MODEL", ""))
    if not model:
        raise RuntimeError("LLM_MODEL must be set in server/.env")
    return model


def _validate_llm_credentials(model: str) -> None:
    lower_model = model.lower()
    if "claude" in lower_model and not os.getenv("ANTHROPIC_API_KEY"):
        raise RuntimeError("ANTHROPIC_API_KEY is not set in server/.env for Claude models")
    if "claude" not in lower_model and not os.getenv("OPENAI_API_KEY"):
        raise RuntimeError("OPENAI_API_KEY is not set in server/.env for non-Claude models")


class _CompletionsProxy:
    def create(self, **kwargs):
        model = kwargs.pop("model", None) or get_llm_model()
        _validate_llm_credentials(model)
        try:
            return completion(model=model, **kwargs)
        except Exception as exc:
            raise RuntimeError("LLM model call failed. Check LLM_MODEL and provider availability.") from exc


class _ChatProxy:
    def __init__(self) -> None:
        self.completions = _CompletionsProxy()


class LiteLLMClient:
    def __init__(self) -> None:
        self.chat = _ChatProxy()


def get_openai() -> LiteLLMClient:
    """Backward-compatible accessor used by existing agent modules."""
    global _llm_client
    if _llm_client is None:
        _llm_client = LiteLLMClient()
    return _llm_client


def extract_json(text: str) -> dict[str, Any]:
    """Extract the first JSON object from a string."""
    if isinstance(text, list):
        text = "\n".join(
            part.get("text", "") if isinstance(part, dict) else str(part)
            for part in text
        )
    text = str(text)
    start = text.find("{")
    end = text.rfind("}") + 1
    if start == -1:
        raise ValueError(f"No JSON object found in LLM response: {text[:300]}")
    return json.loads(text[start:end])


_NUMERIC_NOISE_RE = re.compile(r"[^0-9.eE+\-]")


def parse_float(value: Any, default: float = 0.0) -> float:
    """Coerce a raw value (often a TEXT-typed DB column like sum_on_hand/avg_cost/amount)
    to float, tolerating thousands separators and currency symbols while preserving sign
    and scientific notation. Mirrors safe_numeric() in server/migrations — keep the two in
    sync. Replaces three previously-duplicated (and sign-stripping) _parse_float functions
    that used to live in agents/classification.py, agents/strategy.py, and
    agents/responsibilities.py.
    """
    if value is None:
        return default
    if isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    if not text:
        return default
    cleaned = _NUMERIC_NOISE_RE.sub("", text)
    if not cleaned or not re.search(r"[0-9]", cleaned):
        return default
    try:
        return float(cleaned)
    except ValueError:
        return default


def safe_pg_date_expr(column_name: str) -> str:
    column_text = f"BTRIM(COALESCE({column_name}::text, ''))"
    normalized_mdy = (
        f"LPAD(SPLIT_PART({column_text}, '/', 1), 2, '0') || '/' || "
        f"LPAD(SPLIT_PART({column_text}, '/', 2), 2, '0') || '/' || "
        f"SPLIT_PART({column_text}, '/', 3)"
    )
    normalized_dmy = (
        f"LPAD(SPLIT_PART({column_text}, '/', 1), 2, '0') || '/' || "
        f"LPAD(SPLIT_PART({column_text}, '/', 2), 2, '0') || '/' || "
        f"SPLIT_PART({column_text}, '/', 3)"
    )
    return f"""
    CASE
        WHEN {column_text} = '' THEN NULL
        WHEN {column_text} ~ '^\\d{{4}}-\\d{{2}}-\\d{{2}}$'
            AND TO_CHAR(TO_DATE({column_text}, 'YYYY-MM-DD'), 'YYYY-MM-DD') = {column_text}
            THEN TO_DATE({column_text}, 'YYYY-MM-DD')
        WHEN {column_text} ~ '^\\d{{1,2}}/\\d{{1,2}}/\\d{{4}}$' THEN
            CASE
                WHEN SPLIT_PART({column_text}, '/', 1)::int > 12
                    AND TO_CHAR(TO_DATE({column_text}, 'DD/MM/YYYY'), 'DD/MM/YYYY') = {normalized_dmy}
                    THEN TO_DATE({column_text}, 'DD/MM/YYYY')
                WHEN SPLIT_PART({column_text}, '/', 2)::int > 12
                    AND TO_CHAR(TO_DATE({column_text}, 'MM/DD/YYYY'), 'MM/DD/YYYY') = {normalized_mdy}
                    THEN TO_DATE({column_text}, 'MM/DD/YYYY')
                WHEN TO_CHAR(TO_DATE({column_text}, 'MM/DD/YYYY'), 'MM/DD/YYYY') = {normalized_mdy}
                    THEN TO_DATE({column_text}, 'MM/DD/YYYY')
                WHEN TO_CHAR(TO_DATE({column_text}, 'DD/MM/YYYY'), 'DD/MM/YYYY') = {normalized_dmy}
                    THEN TO_DATE({column_text}, 'DD/MM/YYYY')
                ELSE NULL
            END
        WHEN {column_text} ~ '^\\d{{5}}(?:\\.\\d+)?$'
            THEN DATE '1899-12-30' + FLOOR(({column_text})::numeric)::int
        ELSE NULL
    END
    """
