"""
Shared multi-division agent hub.

One reusable mechanism that every AI agent (current and future) uses to:
  - resolve the Division/Business tag for a request
  - enforce which divisions a user may access
  - persist generated reports
  - persist an agent activity/history trail

Agents are shared across all divisions: nothing here is hardcoded per division.
"""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any, Iterable, Optional

try:
    from server.db import run_query
except ModuleNotFoundError:
    from db import run_query

ALL_DIVISIONS = "All Divisions"

# Register future agents here; no per-division agents are ever created.
AGENT_REGISTRY: dict[str, dict[str, str]] = {
    "classification": {"label": "Classification Agent", "module": "classification_agent"},
    "strategy": {"label": "Strategy Agent", "module": "strategy_agent"},
    "execution": {"label": "Execution Agent", "module": "execution_agent"},
    "pricing": {"label": "Pricing Recommendation Agent", "module": "pricing_agent"},
    "marketplace": {"label": "Marketplace Recommendation Agent", "module": "marketplace_agent"},
    "assistant": {"label": "AI Assistant", "module": "ai_assistant"},
    "responsibilities": {"label": "Responsibility Agent", "module": "ai_assistant"},
}

_DIVISION_KEYS = (
    "division",
    "subsidiary",
    "business_division",
    "business_division_no_hierarchy",
)

CREATE_TABLES_SQL = """
CREATE TABLE IF NOT EXISTS agent_reports (
    id              SERIAL PRIMARY KEY,
    report_name     VARCHAR(255) NOT NULL,
    agent_key       VARCHAR(80)  NOT NULL,
    agent_name      VARCHAR(160) NOT NULL,
    division        VARCHAR(160) NOT NULL DEFAULT 'All Divisions',
    user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name       VARCHAR(160) NOT NULL DEFAULT '',
    report_type     VARCHAR(120) NOT NULL DEFAULT 'Agent Output',
    file_format     VARCHAR(20)  NOT NULL DEFAULT 'XLSX',
    file_size_bytes BIGINT       NOT NULL DEFAULT 0,
    file_location   TEXT         NOT NULL DEFAULT '',
    status          VARCHAR(40)  NOT NULL DEFAULT 'Completed',
    row_count       INTEGER      NOT NULL DEFAULT 0,
    payload         JSONB,
    metadata        JSONB,
    generated_at    TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_activity_log (
    id            SERIAL PRIMARY KEY,
    agent_key     VARCHAR(80)  NOT NULL,
    agent_name    VARCHAR(160) NOT NULL,
    division      VARCHAR(160) NOT NULL DEFAULT 'All Divisions',
    user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name     VARCHAR(160) NOT NULL DEFAULT '',
    action        VARCHAR(200) NOT NULL,
    status        VARCHAR(40)  NOT NULL DEFAULT 'Completed',
    related_type  VARCHAR(80),
    related_id    VARCHAR(200),
    report_id     INTEGER REFERENCES agent_reports(id) ON DELETE SET NULL,
    details       JSONB,
    created_at    TIMESTAMP DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS divisions JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE agent_upload_batches ADD COLUMN IF NOT EXISTS division VARCHAR(160) NOT NULL DEFAULT 'All Divisions';
ALTER TABLE agent_memory ADD COLUMN IF NOT EXISTS division VARCHAR(160) NOT NULL DEFAULT 'All Divisions';

CREATE INDEX IF NOT EXISTS idx_agent_reports_generated_at ON agent_reports(generated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_reports_division ON agent_reports(division);
CREATE INDEX IF NOT EXISTS idx_agent_reports_agent_key ON agent_reports(agent_key);
CREATE INDEX IF NOT EXISTS idx_agent_activity_created_at ON agent_activity_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_activity_division ON agent_activity_log(division);
CREATE INDEX IF NOT EXISTS idx_agent_activity_agent_key ON agent_activity_log(agent_key);
"""


class DivisionAccessError(PermissionError):
    """Raised when a user requests a division they are not authorized for."""


# ── Agent metadata ────────────────────────────────────────────────────────────

def agent_key_of(value: str) -> str:
    key = str(value or "").strip().lower()
    return key if key in AGENT_REGISTRY else (key or "agent")


def agent_label(agent_key: str) -> str:
    return AGENT_REGISTRY.get(agent_key_of(agent_key), {}).get("label") or str(agent_key or "Agent").title()


def agent_module(agent_key: str) -> str:
    return AGENT_REGISTRY.get(agent_key_of(agent_key), {}).get("module") or "reports"


def agent_catalog() -> list[dict[str, str]]:
    return [{"key": key, "label": meta["label"], "module": meta["module"]} for key, meta in AGENT_REGISTRY.items()]


# ── Division resolution and access control ────────────────────────────────────

def normalize_division(value: Any) -> str:
    text = str(value or "").strip()
    return text or ""


def is_admin(user: dict[str, Any]) -> bool:
    return str((user or {}).get("role") or "").strip().lower() == "admin"


def user_divisions(user: dict[str, Any]) -> list[str]:
    """Authorized divisions for a user. An empty list means every division."""
    if is_admin(user):
        return []
    raw = (user or {}).get("divisions")
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except (TypeError, ValueError):
            raw = [raw]
    if not isinstance(raw, list):
        return []
    return [normalize_division(item) for item in raw if normalize_division(item)]


def can_access_division(user: dict[str, Any], division: str) -> bool:
    allowed = user_divisions(user)
    if not allowed:
        return True
    value = normalize_division(division)
    if not value or value == ALL_DIVISIONS:
        return True
    return value.lower() in {item.lower() for item in allowed}


def assert_division_access(user: dict[str, Any], division: str) -> str:
    value = normalize_division(division) or ALL_DIVISIONS
    if not can_access_division(user, value):
        raise DivisionAccessError(f"Not authorized for division: {value}")
    return value


def division_from_payload(*payloads: Any) -> str:
    """Pull a division tag out of transaction/classification style payloads."""
    for payload in payloads:
        if not isinstance(payload, dict):
            continue
        for key in _DIVISION_KEYS:
            value = normalize_division(payload.get(key))
            if value:
                return value
        for nested_key in ("classification", "inventory", "item", "record", "metrics", "strategy"):
            nested = payload.get(nested_key)
            if isinstance(nested, dict):
                found = division_from_payload(nested)
                if found:
                    return found
    return ""


def resolve_division(user: dict[str, Any], requested: Any = None, *payloads: Any) -> str:
    """Division precedence: explicit request → related data → user default → all."""
    explicit = normalize_division(requested)
    if explicit:
        return assert_division_access(user, explicit)

    from_data = division_from_payload(*payloads)
    if from_data and can_access_division(user, from_data):
        return from_data

    allowed = user_divisions(user)
    if len(allowed) == 1:
        return allowed[0]
    return ALL_DIVISIONS


def available_divisions() -> list[str]:
    rows = run_query(
        """
        SELECT DISTINCT subsidiary AS division
        FROM inventory_data
        WHERE subsidiary IS NOT NULL AND subsidiary <> ''
        ORDER BY division ASC
        """
    ) or []
    return [str(row.get("division")) for row in rows if normalize_division(row.get("division"))]


def divisions_for_user(user: dict[str, Any]) -> list[str]:
    allowed = user_divisions(user)
    if not allowed:
        return available_divisions()
    known = {value.lower(): value for value in available_divisions()}
    return [known.get(item.lower(), item) for item in allowed]


# ── Persistence ───────────────────────────────────────────────────────────────

def _json_dumps(value: Any) -> str:
    return json.dumps(value or {}, default=str)


def _user_id(user: dict[str, Any]) -> Optional[int]:
    try:
        uid = int((user or {}).get("id") or 0)
    except (TypeError, ValueError):
        return None
    return uid or None


def _user_name(user: dict[str, Any]) -> str:
    return str((user or {}).get("name") or (user or {}).get("full_name") or (user or {}).get("email") or "")


def save_agent_report(
    *,
    user: dict[str, Any],
    agent_key: str,
    division: str,
    report_name: str,
    report_type: str = "Agent Output",
    file_format: str = "XLSX",
    file_size_bytes: int = 0,
    file_location: str = "",
    status: str = "Completed",
    payload: Optional[dict[str, Any]] = None,
    metadata: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    key = agent_key_of(agent_key)
    rows = payload.get("rows") if isinstance(payload, dict) else None
    row_count = len(rows) if isinstance(rows, list) else 0
    inserted = run_query(
        """
        INSERT INTO agent_reports
            (report_name, agent_key, agent_name, division, user_id, user_name, report_type,
             file_format, file_size_bytes, file_location, status, row_count, payload, metadata)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb)
        RETURNING id, report_name, agent_key, agent_name, division, user_id, user_name, report_type,
                  file_format, file_size_bytes, file_location, status, row_count, generated_at
        """,
        [
            str(report_name or "agent-report"),
            key,
            agent_label(key),
            normalize_division(division) or ALL_DIVISIONS,
            _user_id(user),
            _user_name(user),
            str(report_type or "Agent Output"),
            str(file_format or "XLSX").upper(),
            int(file_size_bytes or 0),
            str(file_location or ""),
            str(status or "Completed"),
            row_count,
            _json_dumps(payload),
            _json_dumps(metadata),
        ],
    )
    return inserted[0] if inserted else {}


def log_agent_activity(
    *,
    user: dict[str, Any],
    agent_key: str,
    division: str,
    action: str,
    status: str = "Completed",
    related_type: str = "",
    related_id: Any = None,
    report_id: Optional[int] = None,
    details: Optional[dict[str, Any]] = None,
) -> None:
    key = agent_key_of(agent_key)
    try:
        run_query(
            """
            INSERT INTO agent_activity_log
                (agent_key, agent_name, division, user_id, user_name, action, status,
                 related_type, related_id, report_id, details)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
            """,
            [
                key,
                agent_label(key),
                normalize_division(division) or ALL_DIVISIONS,
                _user_id(user),
                _user_name(user),
                str(action or "agent.run")[:200],
                str(status or "Completed"),
                str(related_type or "")[:80] or None,
                (str(related_id)[:200] if related_id is not None else None),
                report_id,
                _json_dumps(details),
            ],
            fetch=False,
        )
    except Exception:
        # History logging must never break an agent response.
        pass


def _division_scope(user: dict[str, Any]) -> tuple[str, list[Any]]:
    allowed = user_divisions(user)
    if not allowed:
        return "", []
    placeholders = ", ".join(["%s"] * len(allowed))
    return f"(division = %s OR division IN ({placeholders}))", [ALL_DIVISIONS, *allowed]


def _range_conditions(
    prefix_column: str,
    filters: dict[str, Any],
) -> tuple[list[str], list[Any]]:
    conditions: list[str] = []
    params: list[Any] = []
    date_from = normalize_division(filters.get("date_from"))
    date_to = normalize_division(filters.get("date_to"))
    if date_from:
        conditions.append(f"{prefix_column} >= %s")
        params.append(date_from)
    if date_to:
        conditions.append(f"{prefix_column} < (%s::date + INTERVAL '1 day')")
        params.append(date_to)
    return conditions, params


def _apply_common_filters(
    user: dict[str, Any],
    filters: dict[str, Any],
    date_column: str,
    searchable: Iterable[str],
) -> tuple[str, list[Any]]:
    conditions: list[str] = []
    params: list[Any] = []

    scope_sql, scope_params = _division_scope(user)
    if scope_sql:
        conditions.append(scope_sql)
        params.extend(scope_params)

    division = normalize_division(filters.get("division"))
    if division:
        conditions.append("division = %s")
        params.append(division)

    agent = normalize_division(filters.get("agent"))
    if agent:
        conditions.append("(agent_key = %s OR agent_name = %s)")
        params.extend([agent.lower(), agent])

    user_filter = filters.get("user_id")
    if user_filter not in (None, "", 0, "0"):
        conditions.append("user_id = %s")
        params.append(int(user_filter))

    status = normalize_division(filters.get("status"))
    if status:
        conditions.append("status = %s")
        params.append(status)

    range_conditions, range_params = _range_conditions(date_column, filters)
    conditions.extend(range_conditions)
    params.extend(range_params)

    search = normalize_division(filters.get("search"))
    if search:
        columns = list(searchable)
        conditions.append("(" + " OR ".join(f"{column} ILIKE %s" for column in columns) + ")")
        params.extend([f"%{search}%"] * len(columns))

    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    return where, params


def list_agent_reports(user: dict[str, Any], filters: dict[str, Any], limit: int, offset: int) -> dict[str, Any]:
    filters = dict(filters or {})
    report_type = normalize_division(filters.pop("report_type", ""))
    where, params = _apply_common_filters(
        user,
        filters,
        "generated_at",
        ["report_name", "agent_name", "division", "user_name", "report_type", "status"],
    )
    if report_type:
        clause = "report_type = %s"
        where = f"{where} AND {clause}" if where else f" WHERE {clause}"
        params.append(report_type)

    total = int(run_query(f"SELECT COUNT(*) AS count FROM agent_reports{where}", params)[0]["count"])
    rows = run_query(
        f"""
        SELECT id, report_name, agent_key, agent_name, division, user_id, user_name, report_type,
               file_format, file_size_bytes, file_location, status, row_count, generated_at
        FROM agent_reports{where}
        ORDER BY generated_at DESC
        LIMIT %s OFFSET %s
        """,
        [*params, limit, offset],
    )
    return {"reports": rows, "total": total, "limit": limit, "offset": offset}


def get_agent_report(user: dict[str, Any], report_id: int) -> Optional[dict[str, Any]]:
    rows = run_query(
        """
        SELECT id, report_name, agent_key, agent_name, division, user_id, user_name, report_type,
               file_format, file_size_bytes, file_location, status, row_count, payload, metadata, generated_at
        FROM agent_reports
        WHERE id = %s
        LIMIT 1
        """,
        [report_id],
    )
    if not rows:
        return None
    report = rows[0]
    if not can_access_division(user, report.get("division")):
        raise DivisionAccessError("Not authorized for this division")
    return report


def delete_agent_report(user: dict[str, Any], report_id: int) -> bool:
    report = get_agent_report(user, report_id)
    if not report:
        return False
    run_query("DELETE FROM agent_reports WHERE id = %s", [report_id], fetch=False)
    return True


def list_agent_activity(user: dict[str, Any], filters: dict[str, Any], limit: int, offset: int) -> dict[str, Any]:
    where, params = _apply_common_filters(
        user,
        filters or {},
        "created_at",
        ["agent_name", "division", "user_name", "action", "status", "related_id"],
    )
    total = int(run_query(f"SELECT COUNT(*) AS count FROM agent_activity_log{where}", params)[0]["count"])
    rows = run_query(
        f"""
        SELECT id, agent_key, agent_name, division, user_id, user_name, action, status,
               related_type, related_id, report_id, details, created_at
        FROM agent_activity_log{where}
        ORDER BY created_at DESC
        LIMIT %s OFFSET %s
        """,
        [*params, limit, offset],
    )
    return {"activity": rows, "total": total, "limit": limit, "offset": offset}


def filter_options(user: dict[str, Any]) -> dict[str, Any]:
    report_types = run_query(
        "SELECT DISTINCT report_type AS value FROM agent_reports WHERE report_type <> '' ORDER BY value ASC"
    ) or []
    statuses = run_query(
        "SELECT DISTINCT status AS value FROM agent_reports WHERE status <> '' ORDER BY value ASC"
    ) or []
    users = run_query(
        """
        SELECT DISTINCT user_id AS id, user_name AS name
        FROM (
            SELECT user_id, user_name FROM agent_reports
            UNION
            SELECT user_id, user_name FROM agent_activity_log
        ) AS combined
        WHERE user_id IS NOT NULL
        ORDER BY name ASC
        """
    ) or []
    return {
        "divisions": divisions_for_user(user),
        "agents": agent_catalog(),
        "report_types": [row["value"] for row in report_types],
        "statuses": [row["value"] for row in statuses],
        "users": users,
        "generated_at": datetime.utcnow().isoformat(),
    }
