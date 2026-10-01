import json
import os
import re
import time
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import logging
from typing import Any, Optional

import bcrypt
import jwt
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.requests import Request
from fastapi.responses import Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, field_validator

try:
    from server.db import run_query, safe_pg_date_expr
    from server.db import DatabaseUnavailableError
    from server import db
    from server import agent_hub
except ModuleNotFoundError:
    from db import run_query, safe_pg_date_expr
    from db import DatabaseUnavailableError
    import db
    import agent_hub

try:
    from agents.orchestrator import run_orchestrator
    from agents.classification import classify_inventory_record, classify_sku
    from agents.strategy import generate_strategy, run_weekly_strategy
    from agents.execution import generate_execution_plan, run_execution_batch, save_learning_event
    from agents.responsibilities import build_marketplace_recommendation_agent, build_responsibility_bundle
except ModuleNotFoundError:
    from server.agents.orchestrator import run_orchestrator
    from server.agents.classification import classify_inventory_record, classify_sku
    from server.agents.strategy import generate_strategy, run_weekly_strategy
    from server.agents.execution import generate_execution_plan, run_execution_batch, save_learning_event
    from server.agents.responsibilities import build_marketplace_recommendation_agent, build_responsibility_bundle

load_dotenv(dotenv_path=Path(__file__).resolve().parent / ".env")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

_DEFAULT_FRONTEND_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
_FRONTEND_ORIGINS = [
    origin.strip()
    for origin in (os.getenv("FRONTEND_ORIGIN") or _DEFAULT_FRONTEND_ORIGINS).split(",")
    if origin.strip()
]


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        db.init_db()
        applied = db.run_migrations()
        if applied:
            logger.info("Database migrations applied: %s", ", ".join(applied))
    except DatabaseUnavailableError as exc:
        logger.warning("Starting API without database connectivity: %s", exc)
    yield
    db.close_db()


app = FastAPI(title="Inventory Backend API", version="2.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_FRONTEND_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

JWT_SECRET = (os.getenv("JWT_SECRET") or "").strip()
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_MINUTES = int(os.getenv("JWT_EXPIRE_MINUTES", "120"))
AUTH_COOKIE = "inventory_session"

if not JWT_SECRET:
    raise RuntimeError("JWT_SECRET is required in server/.env")


@app.middleware("http")
async def cookie_authorization(request: Request, call_next):
    if request.cookies.get(AUTH_COOKIE) and b"authorization" not in dict(request.scope["headers"]):
        request.scope["headers"].append(
            (b"authorization", f"Bearer {request.cookies[AUTH_COOKIE]}".encode("ascii", errors="ignore"))
        )
    return await call_next(request)

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

_PERMISSION_ACTIONS = ["view", "add", "edit", "delete", "export", "approve"]
_PERMISSION_MODULES = [
    "admin_dashboard",
    "activity_logs",
    "dashboard",
    "inventory",
    "suppliers",
    "customers",
    "leads",
    "sales",
    "reports",
    "data_insights",
    "ai_assistant",
    "classification_agent",
    "strategy_agent",
    "execution_agent",
    "pricing_agent",
    "marketplace_agent",
    "notifications",
    "settings",
    "system_settings",
    "user_management",
    "search",
    "profile",
]

_ALLOWED_USER_ROLES = {"admin", "manager", "operator", "viewer"}

# Uploads and batch agent runs process rows synchronously, in the request handler, with
# no background job — an unbounded file/list could hold a worker (and, for the
# assistant-agent upload path, make one LLM call per row) for an unreasonable amount of
# time. This is a backstop, not a tuning knob: raise it only alongside moving these
# endpoints to a background job.
MAX_UPLOAD_ROWS = 2000

_AGENT_UPLOAD_PERMISSION_MAP = {
    "strategy": "strategy_agent",
    "execution": "execution_agent",
    "assistant": "ai_assistant",
    "pricing": "pricing_agent",
    "marketplace": "marketplace_agent",
}


def _default_admin_permissions() -> list[dict[str, Any]]:
    return [
        {
            "module_name": module,
            "can_view": True,
            "can_add": True,
            "can_edit": True,
            "can_delete": True,
            "can_export": True,
            "can_approve": True,
        }
        for module in _PERMISSION_MODULES
    ]


def _normalize_permissions(rows: list[dict[str, Any]]) -> list[str]:
    permissions: list[str] = []
    for row in rows:
        module = (row.get("module_name") or "").strip()
        if not module:
            continue
        if row.get("can_view"):
            permissions.append(f"{module}.view")
        if row.get("can_add"):
            permissions.append(f"{module}.add")
        if row.get("can_edit"):
            permissions.append(f"{module}.edit")
        if row.get("can_delete"):
            permissions.append(f"{module}.delete")
        if row.get("can_export"):
            permissions.append(f"{module}.export")
        if row.get("can_approve"):
            permissions.append(f"{module}.approve")
    return sorted(set(permissions))


def _fetch_user_permissions_rows(user_id: int) -> list[dict[str, Any]]:
    return run_query(
        """
        SELECT module_name, can_view, can_add, can_edit, can_delete, can_export, can_approve
        FROM user_permissions
        WHERE user_id = %s
        ORDER BY module_name ASC
        """,
        [user_id],
    )


def _upsert_user_permissions(user_id: int, permissions: list[dict[str, Any]]) -> None:
    # Replace existing user permissions with the provided matrix.
    run_query("DELETE FROM user_permissions WHERE user_id = %s", [user_id], fetch=False)
    for perm in permissions:
        module_name = (perm.get("module_name") or "").strip().lower()
        if not module_name:
            continue
        if module_name not in _PERMISSION_MODULES:
            continue
        run_query(
            """
            INSERT INTO user_permissions
                (user_id, module_name, can_view, can_add, can_edit, can_delete, can_export, can_approve)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """,
            [
                user_id,
                module_name,
                bool(perm.get("can_view", False)),
                bool(perm.get("can_add", False)),
                bool(perm.get("can_edit", False)),
                bool(perm.get("can_delete", False)),
                bool(perm.get("can_export", False)),
                bool(perm.get("can_approve", False)),
            ],
            fetch=False,
        )


def _user_has_permission(user: dict[str, Any], module: str, action: str) -> bool:
    role = str(user.get("role") or "").strip().lower()
    if role == "admin":
        return True
    permission_key = f"{module}.{action}".lower()
    user_permissions = set(user.get("permissions") or [])
    return permission_key in user_permissions


def _require_permission(authorization: Optional[str], module: str, action: str) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    if not _user_has_permission(user, module, action):
        raise HTTPException(status_code=403, detail=f"Missing permission: {module}.{action}")
    return user


def _require_scoped(
    authorization: Optional[str],
    module: str,
    action: str,
    column: str,
) -> tuple[dict[str, Any], str, list[Any]]:
    """Auth + permission check, plus a ready-to-use division row filter for `column`.

    Returns (user, where_fragment, params). where_fragment has no leading WHERE/AND and
    is "" when the user is unrestricted (admin, or no divisions assigned) — only append
    it to a query's conditions when it's non-empty.
    """
    user = _require_permission(authorization, module, action)
    where, params = agent_hub.division_row_filter(user, column)
    return user, where, params


def _assert_division_access(user: dict[str, Any], division: str, detail: Optional[str] = None) -> None:
    """Raise 403 unless `user` may access this specific division value. Use this (or
    _require_division_access) instead of hand-rolling agent_hub.can_access_division(...)
    + raise HTTPException(...) per endpoint."""
    if division and not agent_hub.can_access_division(user, division):
        raise HTTPException(status_code=403, detail=detail or f"Not authorized for division: {division}")


def _require_division_access(
    authorization: Optional[str],
    module: str,
    action: str,
    division: str,
) -> dict[str, Any]:
    """Auth + permission check, plus a hard check that the user may access `division`
    specifically. Use this for single-record reads/writes; use _require_scoped() instead
    when filtering a list query."""
    user = _require_permission(authorization, module, action)
    _assert_division_access(user, division)
    return user


def _is_admin_user(user: dict[str, Any]) -> bool:
    role = str(user.get("role") or "").strip().lower()
    if role == "admin":
        return True
    permissions = set(user.get("permissions") or [])
    required = {
        "user_management.view",
        "user_management.add",
        "user_management.edit",
        "user_management.delete",
        "user_management.export",
        "user_management.approve",
    }
    return required.issubset(permissions)


def _require_admin(authorization: Optional[str]) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    if not _is_admin_user(user):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


def _agent_division(user: dict[str, Any], requested: Any = None, *payloads: Any) -> str:
    """Resolve the Division/Business tag for any shared agent request."""
    try:
        return agent_hub.resolve_division(user, requested, *payloads)
    except agent_hub.DivisionAccessError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


def _log_agent(
    user: dict[str, Any],
    agent_key: str,
    division: str,
    action: str,
    *,
    status: str = "Completed",
    related_type: str = "",
    related_id: Any = None,
    report_id: Optional[int] = None,
    details: Optional[dict[str, Any]] = None,
) -> None:
    agent_hub.log_agent_activity(
        user=user,
        agent_key=agent_key,
        division=division,
        action=action,
        status=status,
        related_type=related_type,
        related_id=related_id,
        report_id=report_id,
        details=details,
    )


def _normalize_division_list(value: Any) -> list[str]:
    if isinstance(value, str):
        value = [part for part in value.split(",")]
    if not isinstance(value, list):
        return []
    cleaned = [str(item).strip() for item in value if str(item or "").strip()]
    return sorted(set(cleaned))


_BCRYPT_PREFIXES = ("$2a$", "$2b$", "$2y$")


def _is_bcrypt_hash(value: Any) -> bool:
    return isinstance(value, str) and value.startswith(_BCRYPT_PREFIXES)


def _hash_password(raw: str) -> str:
    return bcrypt.hashpw(str(raw or "").encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def _verify_password(raw: str, password_hash: str) -> bool:
    stored = str(password_hash or "")
    raw_bytes = str(raw or "").encode("utf-8")
    if _is_bcrypt_hash(stored):
        try:
            return bcrypt.checkpw(raw_bytes, stored.encode("utf-8"))
        except ValueError:
            return False
    # Legacy plaintext row from before password hashing was introduced.
    # login() upgrades this row to a bcrypt hash immediately after a successful match.
    return raw_bytes == stored.encode("utf-8")


def _log_activity(
    action: str,
    actor_user_id: Optional[int] = None,
    target_type: str = "system",
    target_id: Optional[str] = None,
    details: Optional[dict[str, Any]] = None,
) -> None:
    run_query(
        """
        INSERT INTO activity_logs (action, actor_user_id, target_type, target_id, details)
        VALUES (%s, %s, %s, %s, %s)
        """,
        [action, actor_user_id, target_type, target_id, json.dumps(details or {})],
        fetch=False,
    )


def _public_user(user: dict[str, str]) -> dict[str, Any]:
    uid = int(user.get("id") or 0)
    permission_rows = _fetch_user_permissions_rows(uid) if uid > 0 else []
    permissions = _normalize_permissions(permission_rows)
    if _is_admin_user({"role": user.get("role"), "permissions": permissions}):
        permissions = sorted(
            set(permissions).union({
                "admin_dashboard.view",
                "activity_logs.view",
                "system_settings.view",
                "system_settings.edit",
            })
        )
    return {
        "id": user.get("id"),
        "name": user.get("name", ""),
        "phone": user.get("phone", ""),
        "email": user.get("email", ""),
        "full_name": user.get("name", ""),
        "designation": user.get("designation", ""),
        "company_name": user.get("company_name", ""),
        "role": user.get("role", "user"),
        "is_active": bool(user.get("is_active", True)),
        "profile_preferences": user.get("profile_preferences") if isinstance(user.get("profile_preferences"), dict) else {},
        "divisions": agent_hub.user_divisions({"role": user.get("role"), "divisions": user.get("divisions")}),
        "permissions": permissions,
        "permission_rows": permission_rows,
    }


def _create_access_token(user: dict[str, Any]) -> str:
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=JWT_EXPIRE_MINUTES)
    payload = {
        "sub": str(user["id"]),
        "email": user["email"],
        "designation": user.get("designation", ""),
        "role": user.get("role", "user"),
        "tv": int(user.get("token_version") or 1),
        "exp": int(expires_at.timestamp()),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def _find_user_by_email(email: str) -> Optional[dict[str, Any]]:
    rows = run_query(
        "SELECT id, name, phone, email, designation, company_name, profile_preferences, divisions, role, password_hash, is_active, token_version FROM users WHERE lower(email) = lower(%s) LIMIT 1",
        [email],
    )
    return rows[0] if rows else None


def _find_user_by_id(user_id: int) -> Optional[dict[str, Any]]:
    rows = run_query(
        "SELECT id, name, phone, email, designation, company_name, profile_preferences, divisions, role, password_hash, is_active, token_version FROM users WHERE id = %s LIMIT 1",
        [user_id],
    )
    return rows[0] if rows else None


def _validate_token(token: str) -> Optional[dict[str, Any]]:
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        user_id = int(payload.get("sub", 0))
        if user_id <= 0:
            return None
        user = _find_user_by_id(user_id)
        if not user:
            return None
        # Version-based revocation: a password reset bumps token_version, which
        # immediately invalidates every token issued before it, with no denylist needed.
        token_version = int(payload.get("tv") or 1)
        if token_version != int(user.get("token_version") or 1):
            return None
        return user
    except Exception:
        return None


def _get_user_from_auth_header(authorization: Optional[str]) -> dict[str, Any]:
    if not authorization:
        raise HTTPException(status_code=401, detail="Missing authorization token")
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise HTTPException(status_code=401, detail="Invalid authorization header")
    user = _validate_token(parts[1])
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    if not bool(user.get("is_active", True)):
        raise HTTPException(status_code=403, detail="User account is inactive")
    return _public_user(user)


@app.exception_handler(DatabaseUnavailableError)
def handle_database_unavailable(_: Request, exc: DatabaseUnavailableError) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.exception_handler(HTTPException)
def handle_http_exception(_: Request, exc: HTTPException) -> JSONResponse:
    # Safety net: most routes already wrap their body in
    # `except HTTPException: raise / except Exception: raise HTTPException(500, ...)` so a
    # 403/404/etc. raised inside isn't swallowed by the broad catch-all. A route that
    # forgets that guard still gets the correct status code here instead of a generic 500.
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


@app.get("/health")
def health_check() -> JSONResponse:
    try:
        run_query("SELECT 1", fetch=True)
        return JSONResponse(status_code=200, content={"status": "ok", "db": "connected"})
    except DatabaseUnavailableError:
        return JSONResponse(status_code=503, content={"status": "degraded", "db": "unavailable"})


@app.get("/api/health")
def api_health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/ready")
def api_ready() -> JSONResponse:
    try:
        run_query("SELECT 1")
        return JSONResponse(status_code=200, content={"status": "ok", "db": "connected"})
    except DatabaseUnavailableError:
        return JSONResponse(status_code=503, content={"status": "degraded", "db": "unavailable"})


# ── Pydantic models ──────────────────────────────────────────────────────────

class ChatRequest(BaseModel):
    messages: list[dict[str, Any]]
    division: str = ""


class LoginRequest(BaseModel):
    # Intentionally minimal validation: a login attempt should always reach the actual
    # credential check and, on failure, the rate limiter and the uniform 401 response —
    # never a 422 that (a) reveals password-policy details to an unauthenticated caller
    # and (b) lets a guess dodge the rate limiter entirely by failing Pydantic validation
    # before the route body ever runs. Password-complexity rules belong on account
    # creation/reset (UserCreateRequest/UserPasswordResetRequest), not on login.
    email: str
    password: str


class ClassifyRequest(BaseModel):
    sku: str
    division: str = ""


class ClassifyUploadRequest(BaseModel):
    file_name: str
    records: list[dict[str, Any]]
    file_details: dict[str, Any] = {}

    @field_validator("file_name")
    @classmethod
    def validate_file_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("file_name is required")
        return normalized


class AgentUploadRequest(BaseModel):
    file_name: str
    records: list[dict[str, Any]]
    file_details: dict[str, Any] = {}
    division: str = ""

    @field_validator("file_name")
    @classmethod
    def validate_file_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("file_name is required")
        return normalized


class AgentReportRequest(BaseModel):
    agent: str
    report_name: str
    division: str = ""
    report_type: str = "Agent Output"
    file_format: str = "XLSX"
    file_size_bytes: int = 0
    file_location: str = ""
    status: str = "Completed"
    payload: dict[str, Any] = {}
    metadata: dict[str, Any] = {}

    @field_validator("report_name")
    @classmethod
    def validate_report_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("report_name is required")
        return normalized


class BrandClassifyRequest(BaseModel):
    brand: str
    division: str = ""


class SubsidiaryClassifyRequest(BaseModel):
    subsidiary: str
    division: str = ""


class StrategyRequest(BaseModel):
    classification: dict[str, Any]
    division: str = ""


class StrategyPricingReviewRequest(BaseModel):
    classification: dict[str, Any]
    strategy: dict[str, Any]
    pricing_review: dict[str, Any] = {}
    division: str = ""


class ExecuteRequest(BaseModel):
    classification: dict[str, Any]
    strategy: dict[str, Any]
    division: str = ""


class ExecuteBatchRequest(BaseModel):
    skus: list[dict[str, Any]]


class WeeklyStrategyRefreshRequest(BaseModel):
    master_list: list[dict[str, Any]]
    target_results: dict[str, Any] = {}
    learning_db: dict[str, Any] = {}
    history_analysis: dict[str, Any] = {}


class ProfileUpdateRequest(BaseModel):
    name: str
    email: str
    phone: str = ""
    designation: str = ""
    company_name: str = ""
    profile_preferences: dict[str, Any] = {}

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 2:
            raise ValueError("Name must be at least 2 characters")
        return normalized

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not _EMAIL_RE.match(normalized):
            raise ValueError("Enter a valid email address")
        return normalized

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, value: str) -> str:
        normalized = value.strip()
        if normalized and len(normalized) < 6:
            raise ValueError("Phone number must be at least 6 characters")
        return normalized

    @field_validator("designation")
    @classmethod
    def validate_designation(cls, value: str) -> str:
        normalized = value.strip()
        if normalized and len(normalized) < 2:
            raise ValueError("Designation must be at least 2 characters")
        return normalized

    @field_validator("company_name")
    @classmethod
    def validate_company_name(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) > 160:
            raise ValueError("Company name is too long")
        return normalized

    @field_validator("profile_preferences")
    @classmethod
    def validate_profile_preferences(cls, value: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(value, dict):
            raise ValueError("profile_preferences must be an object")
        allowed = {
            "emailAlerts",
        }
        cleaned: dict[str, Any] = {}
        for key in allowed:
            if key in value:
                cleaned[key] = bool(value.get(key))
        return cleaned


_REQUIRED_CLASSIFICATION_FIELDS = {"sku", "classification_tier", "age_bucket", "priority_score", "metrics"}


def _validate_classification(cls: dict[str, Any]) -> None:
    """Raise 422 if the classification dict is missing required fields."""
    missing = _REQUIRED_CLASSIFICATION_FIELDS - set(cls.keys())
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"Classification is missing required fields: {sorted(missing)}",
        )


def _row_stock_value(row: dict[str, Any]) -> float:
    metrics = row.get("metrics") or {}
    metric_value = metrics.get("value_at_risk") if isinstance(metrics, dict) else None
    value = metric_value if metric_value is not None else row.get("value_at_risk")
    if value is None:
        value = row.get("total_cost")
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def _row_priority(row: dict[str, Any]) -> float:
    try:
        return float(row.get("priority_score") or 0)
    except (TypeError, ValueError):
        return 0.0


def _build_classification_summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    summary = {
        "total_skus": len(rows),
        "total_brands": 0,
        "total_stock_value": 0.0,
        "total_value_at_risk": 0.0,
        "fast_moving_count": 0,
        "slow_moving_count": 0,
        "dead_stock_count": 0,
        "high_margin_count": 0,
        "core_products_count": 0,
        "high_priority_sku_count": 0,
    }
    brand_names: set[str] = set()
    for row in rows:
        brand_name = (row.get("brand") or row.get("agency_brand") or "Unknown").strip() or "Unknown"
        brand_names.add(brand_name)
        stock_value = _row_stock_value(row)
        tier = row.get("classification_tier") or row.get("classification") or ""
        summary["total_stock_value"] += stock_value
        summary["total_value_at_risk"] += stock_value
        if tier == "Fast-Moving":
            summary["fast_moving_count"] += 1
        elif tier == "Slow-Moving":
            summary["slow_moving_count"] += 1
        elif tier == "Dead Stock":
            summary["dead_stock_count"] += 1
        elif tier == "High-Margin":
            summary["high_margin_count"] += 1
        elif tier == "Core Products":
            summary["core_products_count"] += 1
        if _row_priority(row) >= 70:
            summary["high_priority_sku_count"] += 1
    summary["total_brands"] = len(brand_names)
    return summary


def _build_brand_summary(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[str, dict[str, Any]] = {}
    for row in rows:
        brand_name = (row.get("brand") or row.get("agency_brand") or "Unknown").strip() or "Unknown"
        bucket = grouped.setdefault(
            brand_name,
            {
                "brand": brand_name,
                "total_skus": 0,
                "total_stock_value": 0.0,
                "dead_stock_value": 0.0,
                "slow_moving_value": 0.0,
            },
        )
        stock_value = _row_stock_value(row)
        tier = row.get("classification_tier") or row.get("classification") or ""
        bucket["total_skus"] += 1
        bucket["total_stock_value"] += stock_value
        if tier == "Dead Stock":
            bucket["dead_stock_value"] += stock_value
        elif tier == "Slow-Moving":
            bucket["slow_moving_value"] += stock_value
    return sorted(grouped.values(), key=lambda row: row["total_stock_value"], reverse=True)


def _fetch_inventory_rows(where_clause: str = "", params: Optional[list[Any]] = None) -> list[dict[str, Any]]:
    query = f"""
        SELECT inventory_number, item, display_name, location, subsidiary,
               status, sum_on_hand, avg_cost, total_cost,
               product_category, agency_brand, product_segment
        FROM inventory_data
        {where_clause}
        ORDER BY item ASC
    """
    return run_query(query, params or [])


def _classify_inventory_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [classify_inventory_record(row) for row in rows]


class ResponsibilityRequest(BaseModel):
    sku: str
    division: str = ""


_LEAD_STATUS_OPTIONS = {"New", "Qualified", "Negotiation", "Closed Won", "Closed Lost"}


class LeadCreateRequest(BaseModel):
    lead_id: str
    source: str
    amount: str = ""
    status: str

    @field_validator("lead_id")
    @classmethod
    def validate_lead_id(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("lead_id is required")
        return normalized

    @field_validator("source")
    @classmethod
    def validate_source(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("source is required")
        return normalized

    @field_validator("status")
    @classmethod
    def validate_status(cls, value: str) -> str:
        normalized = value.strip()
        if normalized not in _LEAD_STATUS_OPTIONS:
            raise ValueError(f"status must be one of: {', '.join(sorted(_LEAD_STATUS_OPTIONS))}")
        return normalized


class AdminSettingUpdateRequest(BaseModel):
    key: str
    value: Any

    @field_validator("key")
    @classmethod
    def validate_key(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not normalized:
            raise ValueError("Setting key is required")
        if len(normalized) > 120:
            raise ValueError("Setting key is too long")
        return normalized


class PermissionRowRequest(BaseModel):
    module_name: str
    can_view: bool = False
    can_add: bool = False
    can_edit: bool = False
    can_delete: bool = False
    can_export: bool = False
    can_approve: bool = False

    @field_validator("module_name")
    @classmethod
    def validate_module_name(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in _PERMISSION_MODULES:
            raise ValueError("Invalid module name")
        return normalized


class UserCreateRequest(BaseModel):
    name: str
    phone: str
    email: str
    designation: str
    company_name: str = ""
    profile_preferences: dict[str, Any] = {}
    divisions: list[str] = []
    role: str = "user"
    password: str
    is_active: bool = True
    permissions: list[PermissionRowRequest] = []

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 2:
            raise ValueError("Name must be at least 2 characters")
        return normalized

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 6:
            raise ValueError("Phone number must be at least 6 characters")
        return normalized

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not _EMAIL_RE.match(normalized):
            raise ValueError("Enter a valid email address")
        return normalized

    @field_validator("designation")
    @classmethod
    def validate_designation(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 2:
            raise ValueError("Designation must be at least 2 characters")
        return normalized

    @field_validator("company_name")
    @classmethod
    def validate_company_name(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) > 160:
            raise ValueError("Company name is too long")
        return normalized

    @field_validator("profile_preferences")
    @classmethod
    def validate_profile_preferences(cls, value: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(value, dict):
            raise ValueError("profile_preferences must be an object")
        allowed = {
            "emailAlerts",
        }
        cleaned: dict[str, Any] = {}
        for key in allowed:
            if key in value:
                cleaned[key] = bool(value.get(key))
        return cleaned

    @field_validator("role")
    @classmethod
    def validate_role(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in _ALLOWED_USER_ROLES:
            raise ValueError("Invalid role")
        return normalized

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str) -> str:
        if len(value) < 8:
            raise ValueError("Password must be at least 8 characters")
        return value


class UserUpdateRequest(BaseModel):
    name: str
    phone: str
    email: str
    designation: str
    company_name: str = ""
    profile_preferences: dict[str, Any] = {}
    divisions: list[str] = []
    role: str = "user"
    is_active: bool = True
    password: Optional[str] = None
    permissions: list[PermissionRowRequest] = []

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 2:
            raise ValueError("Name must be at least 2 characters")
        return normalized

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 6:
            raise ValueError("Phone number must be at least 6 characters")
        return normalized

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not _EMAIL_RE.match(normalized):
            raise ValueError("Enter a valid email address")
        return normalized

    @field_validator("designation")
    @classmethod
    def validate_designation(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 2:
            raise ValueError("Designation must be at least 2 characters")
        return normalized

    @field_validator("company_name")
    @classmethod
    def validate_company_name(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) > 160:
            raise ValueError("Company name is too long")
        return normalized

    @field_validator("profile_preferences")
    @classmethod
    def validate_profile_preferences(cls, value: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(value, dict):
            raise ValueError("profile_preferences must be an object")
        allowed = {
            "emailAlerts",
        }
        cleaned: dict[str, Any] = {}
        for key in allowed:
            if key in value:
                cleaned[key] = bool(value.get(key))
        return cleaned

    @field_validator("role")
    @classmethod
    def validate_role(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in _ALLOWED_USER_ROLES:
            raise ValueError("Invalid role")
        return normalized

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: Optional[str]) -> Optional[str]:
        if value and len(value) < 8:
            raise ValueError("Password must be at least 8 characters")
        return value


class UserPasswordResetRequest(BaseModel):
    password: str

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str) -> str:
        if len(value) < 8:
            raise ValueError("Password must be at least 8 characters")
        return value


# ── Login rate limiting ──────────────────────────────────────────────────────
# In-memory sliding window — fine for this single-process deployment. If this app is
# ever scaled to multiple workers/instances behind a load balancer, this needs to move
# to a shared store (e.g. Redis) since each process would otherwise track its own
# independent counters.
_LOGIN_RATE_LIMIT_MAX_ATTEMPTS = 5
_LOGIN_RATE_LIMIT_WINDOW_SECONDS = 15 * 60
_login_attempts: dict[str, list[float]] = {}


def _login_rate_limit_key(request: Request, email: str) -> str:
    client_ip = request.client.host if request.client else "unknown"
    return f"{client_ip}:{email.strip().lower()}"


def _recent_login_attempts(key: str) -> list[float]:
    now = time.monotonic()
    attempts = [t for t in _login_attempts.get(key, []) if now - t < _LOGIN_RATE_LIMIT_WINDOW_SECONDS]
    _login_attempts[key] = attempts
    return attempts


def _check_login_rate_limit(request: Request, email: str) -> None:
    key = _login_rate_limit_key(request, email)
    if len(_recent_login_attempts(key)) >= _LOGIN_RATE_LIMIT_MAX_ATTEMPTS:
        raise HTTPException(status_code=429, detail="Too many login attempts. Please try again later.")


def _record_login_failure(request: Request, email: str) -> None:
    key = _login_rate_limit_key(request, email)
    _recent_login_attempts(key).append(time.monotonic())


def _reset_login_attempts(request: Request, email: str) -> None:
    _login_attempts.pop(_login_rate_limit_key(request, email), None)


# ── Agent endpoints ──────────────────────────────────────────────────────────

@app.post("/api/register")
def register() -> dict[str, Any]:
    raise HTTPException(status_code=403, detail="Self-registration is disabled. Contact an administrator.")


@app.post("/api/login")
def login(body: LoginRequest, request: Request, response: Response) -> dict[str, Any]:
    _check_login_rate_limit(request, body.email)
    user = _find_user_by_email(body.email)
    stored_hash = str(user.get("password_hash", "")) if user else ""
    if not user or not _verify_password(body.password, stored_hash):
        _record_login_failure(request, body.email)
        raise HTTPException(status_code=401, detail="Invalid email or password")
    _reset_login_attempts(request, body.email)

    if not _is_bcrypt_hash(stored_hash):
        # Transparently upgrade a legacy plaintext password to bcrypt now that we know it's correct.
        run_query(
            "UPDATE users SET password_hash = %s WHERE id = %s",
            [_hash_password(body.password), user["id"]],
            fetch=False,
        )

    token = _create_access_token(user)
    response.set_cookie(
        AUTH_COOKIE, token, max_age=JWT_EXPIRE_MINUTES * 60,
        httponly=True, secure=True, samesite="strict", path="/api",
    )
    return {
        "user": _public_user(user),
    }


@app.get("/api/me")
def get_me(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    return {"user": user}


@app.put("/api/me")
def update_me(body: ProfileUpdateRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    current_user = _get_user_from_auth_header(authorization)
    user_id = int(current_user.get("id") or 0)
    if user_id <= 0:
        raise HTTPException(status_code=401, detail="Invalid user session")

    duplicate = _find_user_by_email(body.email)
    if duplicate and int(duplicate.get("id") or 0) != user_id:
        raise HTTPException(status_code=409, detail="Email is already registered")

    run_query(
        """
        UPDATE users
        SET name = %s,
            email = %s,
            phone = %s,
            designation = %s,
            company_name = %s,
            profile_preferences = %s::jsonb,
            updated_at = NOW()
        WHERE id = %s
        """,
        [
            body.name,
            body.email,
            body.phone,
            body.designation or (current_user.get("designation") or "Operator"),
            body.company_name,
            json.dumps(body.profile_preferences or {}),
            user_id,
        ],
        fetch=False,
    )

    refreshed = _find_user_by_id(user_id)
    if not refreshed:
        raise HTTPException(status_code=404, detail="User not found")

    _log_activity(
        action="profile.updated",
        actor_user_id=user_id,
        target_type="user",
        target_id=str(user_id),
        details={"email": body.email, "company_name": body.company_name},
    )
    return {"user": _public_user(refreshed)}


@app.get("/api/auth/me")
def get_me_legacy(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    return {"user": user}


@app.post("/api/logout")
def logout(response: Response) -> dict[str, Any]:
    response.delete_cookie(AUTH_COOKIE, path="/api", secure=True, httponly=True, samesite="strict")
    return {"success": True}

@app.post("/api/chat")
def chat(body: ChatRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "ai_assistant", "view")
    if not body.messages:
        raise HTTPException(status_code=400, detail="messages array is required")
    division = _agent_division(user, body.division)
    try:
        result = run_orchestrator(body.messages, requesting_user=user)
        _log_agent(user, "assistant", division, "assistant.chat", related_type="conversation")
        return {**result, "division": division}
    except Exception as exc:
        _log_agent(user, "assistant", division, "assistant.chat", status="Failed", details={"error": str(exc)})
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/assistant/disposal-dashboard")
def get_disposal_dashboard(
    division: str = "",
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    user = _require_permission(authorization, "ai_assistant", "view")
    selected_division = division.strip()
    conditions: list[str] = []
    params: list[Any] = []

    allowed_divisions = agent_hub.user_divisions(user)
    if allowed_divisions:
        conditions.append("LOWER(i.subsidiary) = ANY(%s)")
        params.append([item.lower() for item in allowed_divisions])
    if selected_division and selected_division != agent_hub.ALL_DIVISIONS:
        _assert_division_access(user, selected_division)
        conditions.append("LOWER(i.subsidiary) = LOWER(%s)")
        params.append(selected_division)

    inventory_where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    sales_date = safe_pg_date_expr("sales_date")
    scoped_inventory = f"""
        SELECT i.item, i.inventory_number, i.display_name, i.agency_brand,
               i.product_category, i.subsidiary,
               COALESCE(safe_numeric(i.total_cost), 0) AS stock_value
        FROM inventory_data i
        {inventory_where}
    """
    aged_cte = f"""
        WITH scoped_inventory AS ({scoped_inventory}),
        last_sales AS (
            SELECT item, MAX({sales_date}) AS last_sale_date
            FROM sales_data
            GROUP BY item
        ),
        aged_inventory AS (
            SELECT inventory.*, sales.last_sale_date
            FROM scoped_inventory inventory
            LEFT JOIN last_sales sales ON sales.item = inventory.item
            WHERE sales.last_sale_date IS NULL
               OR sales.last_sale_date <= CURRENT_DATE - INTERVAL '365 days'
        )
    """

    summary = run_query(
        f"{aged_cte} SELECT COALESCE(SUM(stock_value), 0) AS aged_value, COUNT(*) AS aged_items FROM aged_inventory",
        params,
    )[0]
    top_items = run_query(
        f"""{aged_cte}
        SELECT item, inventory_number, display_name, agency_brand, product_category, subsidiary,
               stock_value, last_sale_date
        FROM aged_inventory
        ORDER BY stock_value DESC, item ASC
        LIMIT 6
        """,
        params,
    )
    top_brands = run_query(
        f"""{aged_cte}
        SELECT COALESCE(agency_brand, 'Unbranded') AS label, SUM(stock_value) AS stock_value
        FROM aged_inventory
        GROUP BY agency_brand
        ORDER BY stock_value DESC NULLS LAST
        LIMIT 3
        """,
        params,
    )
    top_categories = run_query(
        f"""{aged_cte}
        SELECT COALESCE(product_category, 'Uncategorised') AS label, SUM(stock_value) AS stock_value
        FROM aged_inventory
        GROUP BY product_category
        ORDER BY stock_value DESC NULLS LAST
        LIMIT 3
        """,
        params,
    )
    sales_scope = f"SELECT DISTINCT item FROM inventory_data i {inventory_where}"
    sales_summary = run_query(
        f"""
        WITH scoped_items AS ({sales_scope}), parsed_sales AS (
            SELECT sales.item, {sales_date} AS sold_at, COALESCE(safe_numeric(sales.amount), 0) AS amount
            FROM sales_data sales
            INNER JOIN scoped_items inventory ON inventory.item = sales.item
        )
        SELECT
            COALESCE(SUM(amount) FILTER (WHERE sold_at >= DATE_TRUNC('week', CURRENT_DATE)), 0) AS cleared_value,
            MAX(sold_at) AS latest_sale_date
        FROM parsed_sales
        """,
        params,
    )[0]

    # TODO: Add division and channel fields to enquiry records, then replace these
    # zero values with scoped enquiry/conversion/channel aggregates.
    channels = [
        {"name": "WhatsApp", "enquiries": 0, "conversions": 0},
        {"name": "Email", "enquiries": 0, "conversions": 0},
        {"name": "Dormant accounts", "enquiries": 0, "conversions": 0},
        {"name": "Marketplaces", "enquiries": 0, "conversions": 0},
    ]
    return {
        "division": selected_division or agent_hub.ALL_DIVISIONS,
        "freshness": {
            "stock": "Live inventory",
            "sales": str(sales_summary.get("latest_sale_date") or "No sales date"),
        },
        "kpis": {
            "aged_stock_value": float(summary.get("aged_value") or 0),
            "aged_item_count": int(summary.get("aged_items") or 0),
            "enquiries": 0,
            "conversions": 0,
            "stock_cleared": float(sales_summary.get("cleared_value") or 0),
            "top_channel": "No data",
        },
        "channels": channels,
        "top_items": top_items,
        "top_brands": top_brands,
        "top_categories": top_categories,
    }


@app.post("/api/classify")
def classify(body: ClassifyRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "classification_agent", "add")
    if not body.sku.strip():
        raise HTTPException(status_code=400, detail="sku is required")
    try:
        result = classify_sku(body.sku)
        if "error" in result:
            # Keep response 200 so frontend can render a user-friendly empty-state
            # instead of surfacing a hard route-level 404 failure.
            _log_agent(
                user,
                "classification",
                _agent_division(user, body.division),
                "classification.classify",
                status="Failed",
                related_type="sku",
                related_id=body.sku,
                details={"error": result["error"]},
            )
            return {
                "error": result["error"],
                "suggestions": result.get("suggestions", []),
                "sku": body.sku,
            }
        division = _agent_division(user, body.division, result)
        metadata_payload = json.dumps({
            "metrics":      result.get("metrics"),
            "data_quality": result.get("data_quality"),
            "reasoning":    result.get("reasoning"),
            "division":     division,
        })
        saved_rows = run_query(
            "INSERT INTO sku_classification (sku, item_name, classification, priority_score, age_bucket, metadata) VALUES (%s, %s, %s, %s, %s, %s) RETURNING *",
            [
                result.get("sku"),
                result.get("display_name"),
                result.get("classification_tier"),
                result.get("priority_score"),
                result.get("age_bucket"),
                metadata_payload,
            ],
        )
        _log_agent(
            user,
            "classification",
            division,
            "classification.classify",
            related_type="sku",
            related_id=result.get("sku"),
            details={"tier": result.get("classification_tier")},
        )
        return {**result, "division": division, "saved_record": saved_rows[0] if saved_rows else None}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


def _row_pick(row: dict[str, Any], *keys: str) -> Any:
    def _has_value(value: Any) -> bool:
        if value is None:
            return False
        if isinstance(value, str) and not value.strip():
            return False
        return True

    def _canonical_key(value: Any) -> str:
        return re.sub(r"[^a-z0-9]+", "", str(value or "").strip().lower())

    for key in keys:
        if key in row and _has_value(row.get(key)):
            return row.get(key)

    canonical_row: dict[str, Any] = {}
    for raw_key, raw_value in row.items():
        normalized_key = _canonical_key(raw_key)
        if normalized_key and normalized_key not in canonical_row:
            canonical_row[normalized_key] = raw_value

    for key in keys:
        value = canonical_row.get(_canonical_key(key))
        if _has_value(value):
            return value
    return None


def _json_safe(value: Any) -> Any:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_json_safe(item) for item in value]
    return value


def _json_dumps(value: Any) -> str:
    return json.dumps(_json_safe(value))


def _parse_excel_date_value(value: Any) -> str | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        value = float(value)

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            serial_days = int(float(value))
            if serial_days <= 0:
                raise ValueError()
            return (date(1899, 12, 30) + timedelta(days=serial_days)).isoformat()
        except Exception as exc:
            raise ValueError(f"Invalid Excel serial date: {value}") from exc

    text = str(value).strip()
    if not text:
        return None

    if re.fullmatch(r"\d+(?:\.\d+)?", text):
        try:
            serial_days = int(float(text))
            if serial_days <= 0:
                raise ValueError()
            return (date(1899, 12, 30) + timedelta(days=serial_days)).isoformat()
        except Exception as exc:
            raise ValueError(f"Invalid Excel serial date: {text}") from exc

    direct_formats = ["%Y-%m-%d", "%Y/%m/%d", "%m-%d-%Y", "%d-%m-%Y"]
    for fmt in direct_formats:
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            pass

    if re.fullmatch(r"\d{1,2}/\d{1,2}/\d{4}", text):
        first, second, year = [int(part) for part in text.split("/")]
        candidate_formats: list[str] = []
        if first > 12:
            candidate_formats = ["%d/%m/%Y"]
        elif second > 12:
            candidate_formats = ["%m/%d/%Y"]
        else:
            candidate_formats = ["%m/%d/%Y", "%d/%m/%Y"]

        for fmt in candidate_formats:
            try:
                return datetime.strptime(text, fmt).date().isoformat()
            except ValueError:
                pass

    raise ValueError(f"Invalid date value: {text}")


def _normalize_upload_row_dates(row: dict[str, Any]) -> dict[str, Any]:
    normalized: dict[str, Any] = {}
    for key, value in row.items():
        if "date" in re.sub(r"[^a-z0-9]+", "", str(key).lower()):
            try:
                normalized[key] = _parse_excel_date_value(value)
            except ValueError as exc:
                raise ValueError(f"Invalid date in column '{key}': {value}") from exc
        else:
            normalized[key] = _json_safe(value)
    return normalized


def _normalize_upload_inventory_row(row: dict[str, Any]) -> dict[str, Any]:
    sku = str(_row_pick(row, "sku_code", "sku", "item", "inventory_number", "item_code") or "").strip()
    item_name = str(_row_pick(row, "display_name", "item_name", "description", "product_name") or "").strip()
    sum_on_hand = _row_pick(row, "sum_on_hand", "on_hand", "qty", "quantity", "stock_on_hand")
    avg_cost = _row_pick(row, "avg_cost", "unit_cost", "cost")
    total_cost = _row_pick(row, "total_cost", "inventory_value", "value")
    payload = {
        "item": sku,
        "inventory_number": str(_row_pick(row, "inventory_number", "inv_no", "inventory_id") or sku),
        "display_name": item_name,
        "agency_brand": str(_row_pick(row, "agency_brand", "brand") or "Unknown"),
        "subsidiary": str(_row_pick(row, "subsidiary", "division", "business_division") or "Unknown"),
        "status": str(_row_pick(row, "status") or "Uploaded"),
        "sum_on_hand": sum_on_hand if sum_on_hand not in (None, "") else "0",
        "avg_cost": avg_cost if avg_cost not in (None, "") else "0",
        "total_cost": total_cost if total_cost not in (None, "") else "0",
        "product_category": str(_row_pick(row, "product_category", "category") or ""),
        "product_segment": str(_row_pick(row, "product_segment", "segment") or ""),
    }
    return payload


def _canonical_upload_column(value: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(value or "").strip().lower())


def _has_any_upload_column(headers: set[str], aliases: list[str]) -> bool:
    return any(_canonical_upload_column(alias) in headers for alias in aliases)


def _validate_upload_template_records(records: list[dict[str, Any]], upload_type: str) -> None:
    invalid_rows = [index + 1 for index, row in enumerate(records) if not isinstance(row, dict)]
    if invalid_rows:
        preview = ", ".join(str(row) for row in invalid_rows[:10])
        suffix = ", ..." if len(invalid_rows) > 10 else ""
        raise HTTPException(
            status_code=400,
            detail=(
                "Invalid file format. Rows must be object-like records. "
                f"Invalid rows: {preview}{suffix}."
            ),
        )

    headers: set[str] = set()
    for row in records:
        for key in row.keys():
            headers.add(_canonical_upload_column(key))

    mandatory_columns = [
        "sku_code",
        "display_name",
        "subsidiary",
        "agency_brand",
        "sum_on_hand",
        "avg_cost",
    ]
    missing_mandatory = [
        column for column in mandatory_columns if _canonical_upload_column(column) not in headers
    ]
    if missing_mandatory:
        raise HTTPException(
            status_code=400,
            detail=f"Missing mandatory column(s): {', '.join(missing_mandatory)}.",
        )


def _save_classification_memory(
    batch_id: int,
    sku: str,
    input_payload: dict[str, Any],
    output_payload: dict[str, Any],
) -> None:
    decision_summary = (
        f"{output_payload.get('classification_tier', 'Unknown')} | "
        f"{output_payload.get('age_bucket', 'Unknown')} | "
        f"Priority {output_payload.get('priority_score', 'N/A')}"
    )
    run_query(
        """
        INSERT INTO classification_agent_memory (agent_name, memory_key, sku, batch_id, input_payload, output_payload, decision_summary)
        VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s)
        """,
        [
            "classification_agent",
            f"upload:{batch_id}:{sku}",
            sku,
            batch_id,
            _json_dumps(input_payload),
            _json_dumps(output_payload),
            decision_summary,
        ],
        fetch=False,
    )


def _persist_strategy_result(classification_payload: dict[str, Any], strategy_payload: dict[str, Any]) -> dict[str, Any] | None:
    sku = classification_payload.get("sku") or classification_payload.get("inventory_number") or ""
    item_name = classification_payload.get("display_name") or classification_payload.get("item_name") or ""
    dr = strategy_payload.get("discount_range", {})
    discount_band = (
        strategy_payload.get("discount_band")
        or strategy_payload.get("new_discount_band")
        or (f"{dr.get('min_percent', '')}-{dr.get('max_percent', '')}%" if dr else None)
    )
    saved_rows = run_query(
        """INSERT INTO sku_strategy
           (sku, item_name, strategy, discount_band, urgency, escalation,
            expected_recovery, marketplaces, action_steps, reasoning, full_output)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
        [
            sku,
            item_name,
            strategy_payload.get("strategy") or strategy_payload.get("new_assigned_strategy"),
            discount_band,
            strategy_payload.get("urgency"),
            strategy_payload.get("escalation"),
            strategy_payload.get("expected_recovery_percent"),
            _json_dumps(strategy_payload.get("new_marketplaces") or strategy_payload.get("marketplaces") or []),
            _json_dumps(strategy_payload.get("action_steps") or []),
            strategy_payload.get("reasoning"),
            _json_dumps(strategy_payload),
        ],
    )
    return saved_rows[0] if saved_rows else None


def _apply_pricing_review(
    *,
    classification: dict[str, Any],
    strategy_payload: dict[str, Any],
    review_payload: dict[str, Any],
    reviewer: dict[str, Any],
) -> dict[str, Any]:
    strategy_out = dict(strategy_payload or {})
    pricing = dict(strategy_out.get("pricing_recommendation") or {})
    strategy_blocks = pricing.get("strategies") if isinstance(pricing.get("strategies"), dict) else {}

    selected_strategy = str(review_payload.get("selected_strategy") or pricing.get("selected_strategy") or "discount_tiering").strip()
    if selected_strategy not in strategy_blocks:
        raise HTTPException(status_code=400, detail="Invalid selected_strategy for pricing review")

    selected_block = dict(strategy_blocks.get(selected_strategy) or {})

    edited_list_price = review_payload.get("recommended_list_price")
    edited_floor_price = review_payload.get("floor_price")
    list_price = float(edited_list_price) if edited_list_price not in (None, "") else float(selected_block.get("recommended_list_price") or pricing.get("recommended_list_price") or 0)
    floor_price = float(edited_floor_price) if edited_floor_price not in (None, "") else float(selected_block.get("floor_price") or pricing.get("floor_price") or 0)

    if list_price < 0 or floor_price < 0:
        raise HTTPException(status_code=400, detail="recommended_list_price and floor_price must be >= 0")
    if floor_price > list_price:
        raise HTTPException(status_code=400, detail="floor_price cannot be greater than recommended_list_price")

    selected_block["recommended_list_price"] = round(list_price, 2)
    selected_block["floor_price"] = round(floor_price, 2)
    strategy_blocks[selected_strategy] = selected_block

    review_notes = str(review_payload.get("notes") or "").strip()
    reviewer_name = str(reviewer.get("name") or reviewer.get("email") or "authorized_user")
    reviewed_at = datetime.now(timezone.utc).isoformat()

    pricing["selected_strategy"] = selected_strategy
    pricing["strategies"] = strategy_blocks
    pricing["recommended_list_price"] = round(list_price, 2)
    pricing["floor_price"] = round(floor_price, 2)
    pricing["review_status"] = "APPROVED"
    pricing["review_required"] = False
    pricing["reviewed_by"] = reviewer_name
    pricing["reviewed_at"] = reviewed_at
    pricing["review_notes"] = review_notes

    strategy_out["pricing_recommendation"] = pricing
    strategy_out["suggested_list_price"] = round(list_price, 2)
    strategy_out["floor_price"] = round(floor_price, 2)
    strategy_out["approval_required"] = False
    strategy_out["pricing_review"] = {
        "status": "APPROVED",
        "reviewed_by": reviewer_name,
        "reviewed_at": reviewed_at,
        "notes": review_notes,
        "was_edited": bool(edited_list_price not in (None, "") or edited_floor_price not in (None, "") or review_notes),
    }
    strategy_out["reviewed_for_downstream_use"] = True
    strategy_out["reviewed_classification_sku"] = classification.get("sku")
    return strategy_out


def _save_agent_memory(
    *,
    agent_name: str,
    batch_id: int,
    row_number: int,
    sku: str,
    input_payload: dict[str, Any],
    output_payload: dict[str, Any],
    decision_summary: str,
) -> None:
    run_query(
        """
        INSERT INTO agent_memory (agent_name, memory_key, sku, batch_id, row_number, input_payload, output_payload, decision_summary)
        VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s)
        """,
        [
            agent_name,
            f"upload:{agent_name}:{batch_id}:{row_number}",
            sku,
            batch_id,
            row_number,
            _json_dumps(input_payload),
            _json_dumps(output_payload),
            decision_summary,
        ],
        fetch=False,
    )


def _agent_upload_permission_module(agent_name: str) -> str:
    module = _AGENT_UPLOAD_PERMISSION_MAP.get(agent_name)
    if not module:
        raise HTTPException(status_code=404, detail="Unsupported agent upload type")
    return module


def _assistant_upload_prompt(raw_row: dict[str, Any], normalized: dict[str, Any]) -> str:
    explicit_prompt = str(_row_pick(raw_row, "query", "prompt", "message") or "").strip()
    if explicit_prompt:
        return explicit_prompt
    sku = str(normalized.get("item") or "").strip() or "Uploaded SKU"
    return (
        f"Analyze this uploaded inventory row and provide actionable recommendations for {sku}. "
        "Focus on disposal priority, channel fit, and next action."
    )


@app.post("/api/agent-uploads/{agent_name}")
def process_agent_upload(
    agent_name: str,
    body: AgentUploadRequest,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    module = _agent_upload_permission_module(agent_name)
    user = _require_permission(authorization, module, "add")
    records = body.records or []
    if not records:
        raise HTTPException(status_code=400, detail="records array is required")
    if len(records) > MAX_UPLOAD_ROWS:
        raise HTTPException(status_code=400, detail=f"Upload exceeds the {MAX_UPLOAD_ROWS}-row limit ({len(records)} rows given). Split the file into smaller batches.")
    _validate_upload_template_records(records, agent_name)
    division = _agent_division(user, body.division, records[0] if isinstance(records[0], dict) else None)

    batch_rows = run_query(
        """
        INSERT INTO agent_upload_batches (agent_name, file_name, uploaded_by, total_records, status, file_details, division)
        VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s)
        RETURNING *
        """,
        [
            agent_name,
            body.file_name,
            int(user.get("id") or 0) or None,
            len(records),
            "processing",
            _json_dumps(body.file_details or {}),
            division,
        ],
    )
    batch = batch_rows[0]
    batch_id = int(batch["id"])

    processed = 0
    failed = 0
    results: list[dict[str, Any]] = []

    for row_number, raw_row in enumerate(records, start=1):
        try:
            if not isinstance(raw_row, dict):
                raise ValueError("Invalid row format")
            prepared_row = _normalize_upload_row_dates(raw_row)
            normalized = _normalize_upload_inventory_row(prepared_row)
            sku_value = str(normalized.get("item") or "").strip()
            if agent_name in {"strategy", "execution"} and not sku_value:
                raise ValueError(
                    "Missing SKU/item value. Required column: sku_code."
                )

            output_payload: dict[str, Any]
            recommendation = ""
            if agent_name == "strategy":
                classification = classify_inventory_record(normalized)
                strategy_result = generate_strategy(classification)
                saved_record = _persist_strategy_result(classification, strategy_result)
                output_payload = {
                    "classification": classification,
                    "strategy": strategy_result,
                    "saved_strategy_record": saved_record,
                }
                recommendation = str(
                    strategy_result.get("next_action")
                    or strategy_result.get("strategy")
                    or strategy_result.get("new_assigned_strategy")
                    or ""
                )
            elif agent_name == "execution":
                classification = classify_inventory_record(normalized)
                strategy_result = generate_strategy(classification)
                execution_result = generate_execution_plan(classification, strategy_result)
                save_learning_event(classification, strategy_result, execution_result)
                output_payload = {
                    "classification": classification,
                    "strategy": strategy_result,
                    "execution": execution_result,
                }
                recommendation = str(
                    ((execution_result.get("master_list_updates") or {}).get("next_action"))
                    or execution_result.get("timeline")
                    or ""
                )
            elif agent_name == "pricing":
                classification = classify_inventory_record(normalized)
                strategy_result = generate_strategy(classification)
                output_payload = {
                    "classification": classification,
                    "pricing_recommendation": strategy_result.get("pricing_recommendation") or {},
                    "strategy": strategy_result,
                }
                recommendation = str(
                    (output_payload["pricing_recommendation"] or {}).get("selected_strategy")
                    or "Pricing recommendation generated"
                )
            elif agent_name == "marketplace":
                recommendation_result = build_marketplace_recommendation_agent(sku_value)
                if recommendation_result.get("error"):
                    raise ValueError(recommendation_result["error"])
                output_payload = recommendation_result
                marketplace = recommendation_result.get("marketplace_recommendation") or {}
                recommendation = str(
                    marketplace.get("primary_marketplace")
                    or marketplace.get("recommended_platform")
                    or "Marketplace recommendation generated"
                )
            else:
                prompt = _assistant_upload_prompt(raw_row, normalized)
                prompt_with_context = f"{prompt}\n\nUploaded Row Data:\n{json.dumps(raw_row, default=str)}"
                assistant_result = run_orchestrator(
                    [{"role": "user", "content": prompt_with_context}],
                    requesting_user=user,
                )
                output_payload = {
                    "prompt": prompt,
                    "assistant": assistant_result,
                }
                recommendation = str(assistant_result.get("reply") or "")

            run_query(
                """
                INSERT INTO agent_upload_items (batch_id, row_number, sku, item_name, input_payload, output_payload, recommendation, status, error_message)
                VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s)
                """,
                [
                    batch_id,
                    row_number,
                    sku_value,
                    normalized.get("display_name") or "",
                    _json_dumps(prepared_row),
                    _json_dumps(output_payload),
                    recommendation,
                    "processed",
                    None,
                ],
                fetch=False,
            )

            decision_summary = recommendation or f"Processed by {agent_name} agent"
            _save_agent_memory(
                agent_name=agent_name,
                batch_id=batch_id,
                row_number=row_number,
                sku=sku_value,
                input_payload=prepared_row,
                output_payload=output_payload,
                decision_summary=decision_summary,
            )
            processed += 1
            results.append({
                "row_number": row_number,
                "sku": sku_value,
                "status": "processed",
                "output": output_payload,
            })
        except Exception as exc:
            failed += 1
            failed_sku = str(_row_pick(raw_row or {}, "sku_code", "sku", "item", "inventory_number", "item_code") or "")
            failed_item_name = str(
                _row_pick(raw_row or {}, "display_name", "item_name", "description", "product_name") or ""
            )
            run_query(
                """
                INSERT INTO agent_upload_items (batch_id, row_number, sku, item_name, input_payload, output_payload, recommendation, status, error_message)
                VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s)
                """,
                [
                    batch_id,
                    row_number,
                    failed_sku,
                    failed_item_name,
                    _json_dumps(raw_row if isinstance(raw_row, dict) else {"raw": str(raw_row)}),
                    _json_dumps({"error": str(exc)}),
                    "",
                    "failed",
                    str(exc),
                ],
                fetch=False,
            )
            results.append({
                "row_number": row_number,
                "sku": failed_sku,
                "status": "failed",
                "error": str(exc),
            })

    summary = {
        "total_records": len(records),
        "processed_records": processed,
        "failed_records": failed,
        "status": "completed" if failed == 0 else "completed_with_errors",
    }
    run_query(
        """
        UPDATE agent_upload_batches
        SET processed_records = %s,
            failed_records = %s,
            status = %s,
            summary = %s::jsonb,
            completed_at = NOW()
        WHERE id = %s
        """,
        [processed, failed, summary["status"], _json_dumps(summary), batch_id],
        fetch=False,
    )

    _log_agent(
        user,
        agent_name,
        division,
        f"{agent_name}.upload_processed",
        status="Completed" if failed == 0 else "Completed with errors",
        related_type="upload_batch",
        related_id=batch_id,
        details={"file_name": body.file_name, "processed": processed, "failed": failed},
    )

    return {
        "batch_id": batch_id,
        "agent_name": agent_name,
        "division": division,
        "file_name": body.file_name,
        "summary": summary,
        "results": results,
    }


@app.get("/api/agent-uploads/{agent_name}")
def list_agent_uploads(
    agent_name: str,
    limit: int = Query(20, ge=1, le=100),
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    module = _agent_upload_permission_module(agent_name)
    user = _require_permission(authorization, module, "view")
    allowed = agent_hub.user_divisions(user)
    division_clause = ""
    params: list[Any] = [agent_name]
    if allowed:
        placeholders = ", ".join(["%s"] * len(allowed))
        division_clause = f" AND (division = %s OR division IN ({placeholders}))"
        params.extend([agent_hub.ALL_DIVISIONS, *allowed])
    rows = run_query(
        f"""
        SELECT id, agent_name, file_name, uploaded_by, division, total_records, processed_records, failed_records,
               status, file_details, summary, started_at, completed_at, created_at
        FROM agent_upload_batches
        WHERE agent_name = %s{division_clause}
        ORDER BY created_at DESC
        LIMIT %s
        """,
        [*params, limit],
    )
    return {"uploads": rows, "limit": limit}


@app.get("/api/agent-uploads/{agent_name}/{batch_id}")
def get_agent_upload_detail(
    agent_name: str,
    batch_id: int,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    module = _agent_upload_permission_module(agent_name)
    user = _require_permission(authorization, module, "view")
    batches = run_query(
        """
        SELECT id, agent_name, file_name, uploaded_by, division, total_records, processed_records, failed_records,
               status, file_details, summary, started_at, completed_at, created_at
        FROM agent_upload_batches
        WHERE id = %s AND agent_name = %s
        LIMIT 1
        """,
        [batch_id, agent_name],
    )
    if not batches:
        raise HTTPException(status_code=404, detail="Upload batch not found")
    if not agent_hub.can_access_division(user, batches[0].get("division")):
        raise HTTPException(status_code=403, detail="Not authorized for this division")
    items = run_query(
        """
        SELECT id, batch_id, row_number, sku, item_name, input_payload, output_payload, recommendation,
               status, error_message, processed_at, created_at
        FROM agent_upload_items
        WHERE batch_id = %s
        ORDER BY row_number ASC
        """,
        [batch_id],
    )
    return {"batch": batches[0], "items": items}


@app.post("/api/classify/upload")
def classify_upload(
    body: ClassifyUploadRequest,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    user = _require_permission(authorization, "classification_agent", "add")
    records = body.records or []
    if not records:
        raise HTTPException(status_code=400, detail="records array is required")
    if len(records) > MAX_UPLOAD_ROWS:
        raise HTTPException(status_code=400, detail=f"Upload exceeds the {MAX_UPLOAD_ROWS}-row limit ({len(records)} rows given). Split the file into smaller batches.")
    _validate_upload_template_records(records, "classification")

    batch_rows = run_query(
        """
        INSERT INTO classification_upload_batches (file_name, uploaded_by, total_records, processed_records, failed_records, status, started_at, metadata)
        VALUES (%s, %s, %s, 0, 0, %s, NOW(), %s::jsonb)
        RETURNING *
        """,
        [
            body.file_name,
            int(user.get("id") or 0) or None,
            len(records),
            "processing",
            _json_dumps(body.file_details or {}),
        ],
    )
    batch = batch_rows[0]
    batch_id = int(batch["id"])

    processed = 0
    failed = 0
    results: list[dict[str, Any]] = []
    for row_number, raw_row in enumerate(records, start=1):
        try:
            if not isinstance(raw_row, dict):
                raise ValueError("Invalid row format")
            prepared_row = _normalize_upload_row_dates(raw_row)
            normalized = _normalize_upload_inventory_row(prepared_row)
            sku_value = str(normalized.get("item") or "").strip()
            if not sku_value:
                raise ValueError("Missing SKU/item value. Required column: sku_code.")

            classification = classify_inventory_record(normalized)
            classification["source"] = "uploaded_inventory"
            classification["upload_batch_id"] = batch_id
            classification["upload_row_number"] = row_number

            metadata_payload = _json_dumps({
                "metrics": classification.get("metrics"),
                "data_quality": classification.get("data_quality"),
                "source": "uploaded_inventory",
                "upload_batch_id": batch_id,
                "upload_row_number": row_number,
                "upload_file": body.file_name,
            })
            saved_rows = run_query(
                """
                INSERT INTO sku_classification (sku, item_name, classification, priority_score, age_bucket, metadata)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING *
                """,
                [
                    classification.get("sku"),
                    classification.get("display_name"),
                    classification.get("classification_tier"),
                    classification.get("priority_score"),
                    classification.get("age_bucket"),
                    metadata_payload,
                ],
            )

            run_query(
                """
                INSERT INTO classification_upload_items (batch_id, row_number, sku, item_name, upload_row, classification, status, error_message)
                VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s)
                """,
                [
                    batch_id,
                    row_number,
                    classification.get("sku"),
                    classification.get("display_name"),
                    _json_dumps(prepared_row),
                    _json_dumps(classification),
                    "processed",
                    None,
                ],
                fetch=False,
            )

            _save_classification_memory(batch_id, classification.get("sku") or sku_value, normalized, classification)
            processed += 1
            results.append({**classification, "saved_record": saved_rows[0] if saved_rows else None})
        except Exception as exc:
            failed += 1
            run_query(
                """
                INSERT INTO classification_upload_items (batch_id, row_number, sku, item_name, upload_row, classification, status, error_message)
                VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s)
                """,
                [
                    batch_id,
                    row_number,
                    str(_row_pick(raw_row or {}, "sku_code", "sku", "item", "inventory_number", "item_code") or ""),
                    str(_row_pick(raw_row or {}, "display_name", "item_name", "description", "product_name") or ""),
                    _json_dumps(raw_row if isinstance(raw_row, dict) else {"raw": str(raw_row)}),
                    _json_dumps({"error": str(exc)}),
                    "failed",
                    str(exc),
                ],
                fetch=False,
            )

    summary = {
        "total_records": len(records),
        "processed_records": processed,
        "failed_records": failed,
        "status": "completed" if failed == 0 else "completed_with_errors",
    }
    run_query(
        """
        UPDATE classification_upload_batches
        SET processed_records = %s,
            failed_records = %s,
            status = %s,
            completed_at = NOW(),
            metadata = COALESCE(metadata, '{}'::jsonb) || %s::jsonb
        WHERE id = %s
        """,
        [processed, failed, summary["status"], _json_dumps({"summary": summary}), batch_id],
        fetch=False,
    )

    return {
        "batch_id": batch_id,
        "file_name": body.file_name,
        "summary": summary,
        "results": results,
    }


@app.get("/api/classify/uploads")
def list_classification_uploads(
    limit: int = Query(20, ge=1, le=100),
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    _require_permission(authorization, "classification_agent", "view")
    rows = run_query(
        """
        SELECT id, file_name, uploaded_by, total_records, processed_records, failed_records,
               status, started_at, completed_at, created_at, metadata
        FROM classification_upload_batches
        ORDER BY created_at DESC
        LIMIT %s
        """,
        [limit],
    )
    return {"uploads": rows, "limit": limit}


@app.get("/api/classify/uploads/{batch_id}")
def get_classification_upload(batch_id: int, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_permission(authorization, "classification_agent", "view")
    batches = run_query(
        """
        SELECT id, file_name, uploaded_by, total_records, processed_records, failed_records,
               status, started_at, completed_at, created_at, metadata
        FROM classification_upload_batches
        WHERE id = %s
        LIMIT 1
        """,
        [batch_id],
    )
    if not batches:
        raise HTTPException(status_code=404, detail="Upload batch not found")
    items = run_query(
        """
        SELECT id, row_number, sku, item_name, upload_row, classification, status, error_message, created_at
        FROM classification_upload_items
        WHERE batch_id = %s
        ORDER BY row_number ASC
        """,
        [batch_id],
    )
    return {"batch": batches[0], "items": items}


@app.post("/api/classify/brand")
def classify_brand(body: BrandClassifyRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user, division_where, division_params = _require_scoped(authorization, "classification_agent", "add", "subsidiary")
    brand = body.brand.strip()
    if not brand:
        raise HTTPException(status_code=400, detail="brand is required")
    try:
        conditions: list[str] = []
        params: list[Any] = []
        if division_where:
            conditions.append(division_where)
            params.extend(division_params)
        if brand.lower() != "all":
            conditions.append("LOWER(COALESCE(agency_brand, '')) = LOWER(%s)")
            params.append(brand)
        where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        rows = _fetch_inventory_rows(where_clause, params)
        classified_rows = _classify_inventory_rows(rows)
        summary = _build_classification_summary(classified_rows)
        return {
            "brand": brand,
            "summary": summary,
            "results": classified_rows,
            "items": classified_rows,
            "classifications": classified_rows,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/classify/subsidiary")
@app.post("/api/classify/division")
def classify_subsidiary(body: SubsidiaryClassifyRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user, division_where, division_params = _require_scoped(authorization, "classification_agent", "add", "subsidiary")
    subsidiary = body.subsidiary.strip()
    if not subsidiary:
        raise HTTPException(status_code=400, detail="subsidiary is required")
    try:
        conditions: list[str] = []
        params: list[Any] = []
        if subsidiary.lower() != "all":
            _assert_division_access(user, subsidiary)
            conditions.append("LOWER(COALESCE(subsidiary, '')) = LOWER(%s)")
            params.append(subsidiary)
        elif division_where:
            conditions.append(division_where)
            params.extend(division_params)
        where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        rows = _fetch_inventory_rows(where_clause, params)
        classified_rows = _classify_inventory_rows(rows)
        summary = _build_classification_summary(classified_rows)
        return {
            "subsidiary": subsidiary,
            "summary": summary,
            "brand_summary": _build_brand_summary(classified_rows),
            "results": classified_rows,
            "items": classified_rows,
            "classifications": classified_rows,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/strategy")
def strategy(body: StrategyRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "strategy_agent", "add")
    _validate_classification(body.classification)
    division = _agent_division(user, body.division, body.classification)
    try:
        result = generate_strategy(body.classification)
        saved_record = _persist_strategy_result(body.classification, result)
        _log_agent(
            user,
            "strategy",
            division,
            "strategy.generate",
            related_type="sku",
            related_id=body.classification.get("sku"),
            details={"strategy": result.get("strategy")},
        )
        return {**result, "division": division, "saved_record": saved_record}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/strategy/weekly-refresh")
def strategy_weekly_refresh(body: WeeklyStrategyRefreshRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    """Makes agents.strategy.run_weekly_strategy (fully implemented, previously
    unreachable — no route or scheduler ever called it) available on demand."""
    user = _require_permission(authorization, "strategy_agent", "approve")
    if not body.master_list:
        raise HTTPException(status_code=400, detail="master_list is required")
    if len(body.master_list) > MAX_UPLOAD_ROWS:
        raise HTTPException(status_code=400, detail=f"master_list exceeds the {MAX_UPLOAD_ROWS}-row limit ({len(body.master_list)} rows given).")
    division = _agent_division(user, None, *body.master_list)
    try:
        results = run_weekly_strategy(
            body.master_list,
            target_results=body.target_results,
            learning_db=body.learning_db,
            history_analysis=body.history_analysis,
        )
        _log_agent(
            user,
            "strategy",
            division,
            "strategy.weekly_refresh",
            related_type="batch",
            related_id=f"{len(body.master_list)} SKUs",
            details={"sku_count": len(body.master_list)},
        )
        return {"results": results, "division": division}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/pricing-recommendation")
def pricing_recommendation(body: StrategyRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "pricing_agent", "add")
    _validate_classification(body.classification)
    division = _agent_division(user, body.division, body.classification)
    try:
        result = generate_strategy(body.classification)
        _log_agent(
            user,
            "pricing",
            division,
            "pricing.recommend",
            related_type="sku",
            related_id=body.classification.get("sku"),
            details={"selected_strategy": (result.get("pricing_recommendation") or {}).get("selected_strategy")},
        )
        return {
            "sku": body.classification.get("sku") or body.classification.get("item"),
            "division": division,
            "classification": body.classification,
            "pricing_recommendation": result.get("pricing_recommendation") or {},
            "strategy": result,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/strategy/review-pricing")
def review_strategy_pricing(body: StrategyPricingReviewRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    reviewer = _require_permission(authorization, "strategy_agent", "approve")
    _validate_classification(body.classification)
    if not isinstance(body.strategy, dict) or not body.strategy:
        raise HTTPException(status_code=400, detail="strategy payload is required")
    division = _agent_division(reviewer, body.division, body.classification, body.strategy)
    try:
        reviewed_strategy = _apply_pricing_review(
            classification=body.classification,
            strategy_payload=body.strategy,
            review_payload=body.pricing_review or {},
            reviewer=reviewer,
        )
        saved_record = _persist_strategy_result(body.classification, reviewed_strategy)
        _log_agent(
            reviewer,
            "strategy",
            division,
            "strategy.pricing_reviewed",
            status="Approved",
            related_type="sku",
            related_id=body.classification.get("sku"),
        )
        return {
            "strategy": reviewed_strategy,
            "division": division,
            "saved_record": saved_record,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/execute")
def execute(body: ExecuteRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "execution_agent", "add")
    _validate_classification(body.classification)
    division = _agent_division(user, body.division, body.classification, body.strategy)
    try:
        result = generate_execution_plan(body.classification, body.strategy)
        save_learning_event(body.classification, body.strategy, result)
        _log_agent(
            user,
            "execution",
            division,
            "execution.plan",
            related_type="sku",
            related_id=body.classification.get("sku"),
        )
        return {**result, "division": division}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/execute/batch")
def execute_batch(body: ExecuteBatchRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    """Makes agents.execution.run_execution_batch (fully implemented, previously
    unreachable — no route or scheduler ever called it) available on demand."""
    user = _require_permission(authorization, "execution_agent", "approve")
    if not body.skus:
        raise HTTPException(status_code=400, detail="skus is required")
    if len(body.skus) > MAX_UPLOAD_ROWS:
        raise HTTPException(status_code=400, detail=f"skus exceeds the {MAX_UPLOAD_ROWS}-row limit ({len(body.skus)} rows given).")
    division = _agent_division(user, None, *body.skus)
    try:
        result = run_execution_batch(body.skus)
        _log_agent(
            user,
            "execution",
            division,
            "execution.batch",
            related_type="batch",
            related_id=f"{len(body.skus)} SKUs",
            details={"sku_count": len(body.skus), "listings_created": result.get("listings_created")},
        )
        return {**result, "division": division}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/responsibilities")
def responsibilities(body: ResponsibilityRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "ai_assistant", "view")
    if not body.sku.strip():
        raise HTTPException(status_code=400, detail="sku is required")
    try:
        result = build_responsibility_bundle(body.sku)
        if "error" in result:
            return {
                "error": result["error"],
                "suggestions": result.get("suggestions", []),
                "sku": body.sku,
            }
        division = _agent_division(user, body.division, result, result.get("classification"))
        _log_agent(user, "responsibilities", division, "responsibilities.bundle", related_type="sku", related_id=body.sku)
        return {**result, "division": division}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/marketplace-recommendation")
def marketplace_recommendation(body: ResponsibilityRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "marketplace_agent", "view")
    if not body.sku.strip():
        raise HTTPException(status_code=400, detail="sku is required")
    try:
        result = build_marketplace_recommendation_agent(body.sku)
        if "error" in result:
            return {
                "error": result["error"],
                "suggestions": result.get("suggestions", []),
                "sku": body.sku,
            }
        division = _agent_division(user, body.division, result, result.get("classification"))
        _log_agent(user, "marketplace", division, "marketplace.recommend", related_type="sku", related_id=body.sku)
        return {**result, "division": division}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/users")
def list_users(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_admin(authorization)
    rows = run_query(
        """
        SELECT id, name, phone, email, designation, company_name, profile_preferences, divisions, role, is_active, created_at, updated_at
        FROM users
        ORDER BY created_at DESC
        """
    )
    users: list[dict[str, Any]] = []
    for row in rows:
        row_copy = dict(row)
        uid = int(row_copy.get("id") or 0)
        permission_rows = _fetch_user_permissions_rows(uid)
        row_copy["permissions"] = _normalize_permissions(permission_rows)
        row_copy["permission_rows"] = permission_rows
        users.append(row_copy)
    return {"users": users}


@app.post("/api/users")
def create_user(body: UserCreateRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    admin_user = _require_admin(authorization)
    existing = _find_user_by_email(body.email)
    if existing:
        raise HTTPException(status_code=409, detail="Email is already registered")

    rows = run_query(
        """
        INSERT INTO users (name, phone, email, designation, company_name, profile_preferences, divisions, role, password_hash, is_active, updated_at)
        VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s, NOW())
        RETURNING id, name, phone, email, designation, company_name, profile_preferences, divisions, role, is_active, created_at, updated_at
        """,
        [body.name, body.phone, body.email, body.designation, body.company_name, json.dumps(body.profile_preferences or {}), json.dumps(_normalize_division_list(body.divisions)), body.role, _hash_password(body.password), body.is_active],
    )
    user = rows[0]
    _upsert_user_permissions(int(user["id"]), [p.model_dump() for p in body.permissions])
    user["permission_rows"] = _fetch_user_permissions_rows(int(user["id"]))
    user["permissions"] = _normalize_permissions(user["permission_rows"])
    _log_activity(
        action="user.created",
        actor_user_id=int(admin_user.get("id") or 0),
        target_type="user",
        target_id=str(user.get("id")),
        details={"email": user.get("email"), "role": user.get("role")},
    )
    return {"user": user}


@app.put("/api/users/{user_id}")
def update_user(user_id: int, body: UserUpdateRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    admin_user = _require_admin(authorization)
    existing = _find_user_by_id(user_id)
    if not existing:
        raise HTTPException(status_code=404, detail="User not found")

    duplicate = _find_user_by_email(body.email)
    if duplicate and int(duplicate.get("id") or 0) != user_id:
        raise HTTPException(status_code=409, detail="Email is already registered")

    if body.password:
        run_query(
            """
            UPDATE users
            SET name = %s, phone = %s, email = %s, designation = %s, role = %s,
                company_name = %s, profile_preferences = %s::jsonb, divisions = %s::jsonb,
                is_active = %s, password_hash = %s, token_version = token_version + 1, updated_at = NOW()
            WHERE id = %s
            """,
            [
                body.name,
                body.phone,
                body.email,
                body.designation,
                body.role,
                body.company_name,
                json.dumps(body.profile_preferences or {}),
                json.dumps(_normalize_division_list(body.divisions)),
                body.is_active,
                _hash_password(body.password),
                user_id,
            ],
            fetch=False,
        )
    else:
        run_query(
            """
            UPDATE users
            SET name = %s, phone = %s, email = %s, designation = %s, role = %s,
                company_name = %s, profile_preferences = %s::jsonb, divisions = %s::jsonb,
                is_active = %s, updated_at = NOW()
            WHERE id = %s
            """,
            [
                body.name,
                body.phone,
                body.email,
                body.designation,
                body.role,
                body.company_name,
                json.dumps(body.profile_preferences or {}),
                json.dumps(_normalize_division_list(body.divisions)),
                body.is_active,
                user_id,
            ],
            fetch=False,
        )

    _upsert_user_permissions(user_id, [p.model_dump() for p in body.permissions])
    rows = run_query(
        """
        SELECT id, name, phone, email, designation, company_name, profile_preferences, divisions, role, is_active, created_at, updated_at
        FROM users
        WHERE id = %s
        LIMIT 1
        """,
        [user_id],
    )
    user = rows[0]
    user["permission_rows"] = _fetch_user_permissions_rows(user_id)
    user["permissions"] = _normalize_permissions(user["permission_rows"])
    _log_activity(
        action="user.updated",
        actor_user_id=int(admin_user.get("id") or 0),
        target_type="user",
        target_id=str(user_id),
        details={"email": user.get("email"), "role": user.get("role"), "is_active": user.get("is_active")},
    )
    return {"user": user}


@app.put("/api/users/{user_id}/password")
def reset_user_password(
    user_id: int,
    body: UserPasswordResetRequest,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    """Password-only reset, independent of UserUpdateRequest's full-profile validation
    (name/phone/designation/etc.) so a legacy row with incomplete data can still have its
    password reset."""
    admin_user = _require_admin(authorization)
    existing = _find_user_by_id(user_id)
    if not existing:
        raise HTTPException(status_code=404, detail="User not found")

    run_query(
        # Bumping token_version invalidates every JWT issued before this reset — the
        # user (or whoever holds a leaked token) is signed out everywhere immediately.
        "UPDATE users SET password_hash = %s, token_version = token_version + 1, updated_at = NOW() WHERE id = %s",
        [_hash_password(body.password), user_id],
        fetch=False,
    )
    _log_activity(
        action="user.password_reset",
        actor_user_id=int(admin_user.get("id") or 0),
        target_type="user",
        target_id=str(user_id),
        details={"email": existing.get("email")},
    )
    return {"success": True}


@app.delete("/api/users/{user_id}")
def delete_user(user_id: int, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    admin_user = _require_admin(authorization)
    if user_id == int(admin_user.get("id") or 0):
        raise HTTPException(status_code=400, detail="You cannot delete your own account")

    existing = _find_user_by_id(user_id)
    if not existing:
        raise HTTPException(status_code=404, detail="User not found")

    run_query("DELETE FROM users WHERE id = %s", [user_id], fetch=False)
    _log_activity(
        action="user.deleted",
        actor_user_id=int(admin_user.get("id") or 0),
        target_type="user",
        target_id=str(user_id),
        details={"email": existing.get("email")},
    )
    return {"deleted": True, "user_id": user_id}


@app.get("/api/admin/overview")
def admin_overview(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_admin(authorization)
    total_users = int(run_query("SELECT COUNT(*) AS count FROM users")[0]["count"])
    active_users = int(run_query("SELECT COUNT(*) AS count FROM users WHERE is_active = TRUE")[0]["count"])
    admin_users = int(run_query("SELECT COUNT(*) AS count FROM users WHERE LOWER(role) = 'admin'")[0]["count"])
    setting_count = int(run_query("SELECT COUNT(*) AS count FROM system_settings")[0]["count"])
    logs_24h = int(
        run_query(
            "SELECT COUNT(*) AS count FROM activity_logs WHERE created_at >= NOW() - INTERVAL '24 hours'"
        )[0]["count"]
    )
    return {
        "total_users": total_users,
        "active_users": active_users,
        "inactive_users": total_users - active_users,
        "admin_users": admin_users,
        "settings_count": setting_count,
        "logs_last_24h": logs_24h,
    }


@app.get("/api/admin/settings")
def get_admin_settings(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_admin(authorization)
    defaults = {
        "maintenance_mode": False,
        "allow_self_registration": False,
        "session_timeout_minutes": JWT_EXPIRE_MINUTES,
        "default_user_role": "operator",
    }
    rows = run_query("SELECT key, value, updated_at, updated_by FROM system_settings ORDER BY key ASC")
    stored = {row["key"]: row["value"] for row in rows}
    return {
        "settings": {**defaults, **stored},
        "rows": rows,
    }


@app.put("/api/admin/settings")
def update_admin_setting(
    body: AdminSettingUpdateRequest,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    admin_user = _require_admin(authorization)
    run_query(
        """
        INSERT INTO system_settings (key, value, updated_by, updated_at)
        VALUES (%s, %s::jsonb, %s, NOW())
        ON CONFLICT (key)
        DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
        """,
        [body.key, json.dumps(body.value), int(admin_user.get("id") or 0)],
        fetch=False,
    )
    _log_activity(
        action="system_setting.updated",
        actor_user_id=int(admin_user.get("id") or 0),
        target_type="system_setting",
        target_id=body.key,
        details={"value": body.value},
    )
    return {"updated": True, "key": body.key, "value": body.value}


@app.get("/api/admin/activity-logs")
def get_admin_activity_logs(
    limit: int = Query(100, ge=1, le=500),
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    _require_admin(authorization)
    rows = run_query(
        """
        SELECT
            l.id,
            l.action,
            l.target_type,
            l.target_id,
            l.details,
            l.created_at,
            u.email AS actor_email,
            u.name AS actor_name
        FROM activity_logs l
        LEFT JOIN users u ON l.actor_user_id = u.id
        ORDER BY l.created_at DESC
        LIMIT %s
        """,
        [limit],
    )
    return {"logs": rows, "limit": limit}


# ── Shared multi-division agent hub ───────────────────────────────────────────

@app.get("/api/divisions")
def list_divisions(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    divisions = agent_hub.divisions_for_user(user)
    return {
        "divisions": divisions,
        "all_divisions_label": agent_hub.ALL_DIVISIONS,
        "restricted": bool(agent_hub.user_divisions(user)),
        "agents": agent_hub.agent_catalog(),
    }


@app.get("/api/agent-reports/filter-options")
def get_agent_report_filter_options(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "reports", "view")
    return agent_hub.filter_options(user)


@app.get("/api/agent-reports")
def list_agent_reports(
    division: str = "",
    agent: str = "",
    user_id: str = "",
    report_type: str = "",
    status: str = "",
    date_from: str = "",
    date_to: str = "",
    search: str = "",
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    user = _require_permission(authorization, "reports", "view")
    filters = {
        "division": division,
        "agent": agent,
        "user_id": user_id,
        "report_type": report_type,
        "status": status,
        "date_from": date_from,
        "date_to": date_to,
        "search": search,
    }
    try:
        return agent_hub.list_agent_reports(user, filters, limit, offset)
    except agent_hub.DivisionAccessError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


@app.post("/api/agent-reports")
def create_agent_report(
    body: AgentReportRequest,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    agent_key = agent_hub.agent_key_of(body.agent)
    module = agent_hub.agent_module(agent_key)
    if not (_user_has_permission(user, module, "view") or _user_has_permission(user, "reports", "add")):
        raise HTTPException(status_code=403, detail=f"Missing permission: {module}.view")

    division = _agent_division(user, body.division, body.metadata, body.payload)
    report = agent_hub.save_agent_report(
        user=user,
        agent_key=agent_key,
        division=division,
        report_name=body.report_name,
        report_type=body.report_type,
        file_format=body.file_format,
        file_size_bytes=body.file_size_bytes,
        file_location=body.file_location,
        status=body.status,
        payload=body.payload,
        metadata=body.metadata,
    )
    _log_agent(
        user,
        agent_key,
        division,
        "report.generated",
        status=body.status or "Completed",
        related_type="report",
        related_id=report.get("id"),
        report_id=int(report.get("id")) if report.get("id") else None,
        details={"report_name": body.report_name, "report_type": body.report_type},
    )
    return {"report": report}


@app.get("/api/agent-reports/{report_id}")
def get_agent_report_detail(
    report_id: int,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    user = _require_permission(authorization, "reports", "view")
    try:
        report = agent_hub.get_agent_report(user, report_id)
    except agent_hub.DivisionAccessError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    if not report:
        raise HTTPException(status_code=404, detail="Report not found")
    return {"report": report}


@app.delete("/api/agent-reports/{report_id}")
def remove_agent_report(
    report_id: int,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    user = _require_permission(authorization, "reports", "delete")
    try:
        deleted = agent_hub.delete_agent_report(user, report_id)
    except agent_hub.DivisionAccessError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Report not found")
    return {"success": True}


@app.get("/api/agent-activity")
def list_agent_activity(
    division: str = "",
    agent: str = "",
    user_id: str = "",
    status: str = "",
    date_from: str = "",
    date_to: str = "",
    search: str = "",
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    user = _require_permission(authorization, "reports", "view")
    filters = {
        "division": division,
        "agent": agent,
        "user_id": user_id,
        "status": status,
        "date_from": date_from,
        "date_to": date_to,
        "search": search,
    }
    return agent_hub.list_agent_activity(user, filters, limit, offset)


# ── Notifications endpoint ────────────────────────────────────────────────────

@app.get("/api/notifications")
def get_notifications(authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    """
    Generates a live notification feed for the Inventory Disposal AI Agent v4.0.
    Pulls from:
      - inventory_data  (zero/low stock, high-value items)
      - sku_classification  (MIRF flags, Dead Stock, high priority scores, recent activity)
    """
    try:
        user = _require_permission(authorization, "notifications", "view")
        # sku_classification has no subsidiary/division column of its own, so division
        # scoping for it is applied via a join back to inventory_data on the SKU.
        joined_where, joined_params = agent_hub.division_row_filter(user, "inv.subsidiary")
        joined_and = f" AND {joined_where}" if joined_where else ""
        direct_where, direct_params = agent_hub.division_row_filter(user, "subsidiary")
        direct_and = f" AND {direct_where}" if direct_where else ""

        notifications: list[dict[str, Any]] = []
        nid = 1

        # 1. MIRF-flagged SKUs (stock cover = 0, no inbound PO)
        mirf_rows = run_query(
            f"""
            SELECT sc.sku, sc.classification, sc.priority_score, sc.classified_at
            FROM sku_classification sc
            LEFT JOIN inventory_data inv ON inv.item = sc.sku
            WHERE sc.metadata->>'mirf_flag' = 'true'{joined_and}
            ORDER BY sc.classified_at DESC
            LIMIT 10
            """,
            joined_params,
        ) or []
        for r in mirf_rows:
            notifications.append({
                "id": nid, "type": "critical",
                "category": "MIRF Alert",
                "title": f"MIRF Flag Raised — {r['sku']}",
                "message": f"SKU {r['sku']} has zero stock cover with no inbound PO. Immediate action required.",
                "priority_score": r.get("priority_score"),
                "date": str(r.get("classified_at") or ""),
                "read": False,
            })
            nid += 1

        # 2. Dead Stock SKUs classified in the last 30 days
        dead_rows = run_query(
            f"""
            SELECT sc.sku, sc.priority_score, sc.classified_at
            FROM sku_classification sc
            LEFT JOIN inventory_data inv ON inv.item = sc.sku
            WHERE sc.classification ILIKE '%%dead%%'
              AND sc.classified_at >= NOW() - INTERVAL '30 days'{joined_and}
            ORDER BY sc.priority_score DESC NULLS LAST
            LIMIT 10
            """,
            joined_params,
        ) or []
        for r in dead_rows:
            notifications.append({
                "id": nid, "type": "warning",
                "category": "Dead Stock",
                "title": f"Dead Stock Detected — {r['sku']}",
                "message": f"SKU {r['sku']} classified as Dead Stock (priority score {r.get('priority_score', '—')}). Bulk Liquidation or Export Clearance recommended.",
                "priority_score": r.get("priority_score"),
                "date": str(r.get("classified_at") or ""),
                "read": False,
            })
            nid += 1

        # 3. High priority score SKUs (≥ 75) not yet actioned
        high_priority = run_query(
            f"""
            SELECT sc.sku, sc.classification, sc.priority_score, sc.classified_at
            FROM sku_classification sc
            LEFT JOIN inventory_data inv ON inv.item = sc.sku
            WHERE sc.priority_score >= 75{joined_and}
            ORDER BY sc.priority_score DESC
            LIMIT 8
            """,
            joined_params,
        ) or []
        for r in high_priority:
            notifications.append({
                "id": nid, "type": "warning",
                "category": "High Priority",
                "title": f"High Priority SKU — {r['sku']}",
                "message": f"{r.get('classification','Unknown')} tier · Priority score {r.get('priority_score','—')}/100. Escalation may be required.",
                "priority_score": r.get("priority_score"),
                "date": str(r.get("classified_at") or ""),
                "read": False,
            })
            nid += 1

        # 4. Zero on-hand inventory items (live stock)
        zero_stock = run_query(
            f"""
            SELECT item, display_name, subsidiary, total_cost
            FROM inventory_data
            WHERE COALESCE(safe_numeric(sum_on_hand::text), 0) = 0
              AND COALESCE(safe_numeric(total_cost::text), 0) > 0{direct_and}
            ORDER BY COALESCE(safe_numeric(total_cost::text), 0) DESC
            LIMIT 5
            """,
            direct_params,
        ) or []
        for r in zero_stock:
            notifications.append({
                "id": nid, "type": "warning",
                "category": "Zero Stock",
                "title": f"Zero On-Hand — {r.get('display_name') or r['item']}",
                "message": f"Item {r['item']} ({r.get('subsidiary','')}) has zero units on hand. Review replenishment or write-off.",
                "priority_score": None,
                "date": "",
                "read": False,
            })
            nid += 1

        # 5. Low stock items (< 10 units) — top 5 by value
        low_stock = run_query(
            f"""
            SELECT item, display_name, sum_on_hand, subsidiary
            FROM inventory_data
            WHERE COALESCE(safe_numeric(sum_on_hand::text), 0) > 0
              AND COALESCE(safe_numeric(sum_on_hand::text), 0) < 10{direct_and}
            ORDER BY COALESCE(safe_numeric(total_cost::text), 0) DESC
            LIMIT 5
            """,
            direct_params,
        ) or []
        for r in low_stock:
            notifications.append({
                "id": nid, "type": "info",
                "category": "Low Stock",
                "title": f"Low Stock Alert — {r.get('display_name') or r['item']}",
                "message": f"Only {r.get('sum_on_hand','?')} unit(s) remaining for {r['item']} in {r.get('subsidiary','')}.",
                "priority_score": None,
                "date": "",
                "read": False,
            })
            nid += 1

        # 6. Recent classification activity (last 7 days)
        recent = run_query(
            f"""
            SELECT sc.sku, sc.classification, sc.classified_at
            FROM sku_classification sc
            LEFT JOIN inventory_data inv ON inv.item = sc.sku
            WHERE sc.classified_at >= NOW() - INTERVAL '7 days'{joined_and}
            ORDER BY sc.classified_at DESC
            LIMIT 5
            """,
            joined_params,
        ) or []
        for r in recent:
            notifications.append({
                "id": nid, "type": "success",
                "category": "Classification",
                "title": f"SKU Classified — {r['sku']}",
                "message": f"{r['sku']} classified as {r.get('classification','Unknown')} and added to the Disposal Master List.",
                "priority_score": None,
                "date": str(r.get("classified_at") or ""),
                "read": True,
            })
            nid += 1

        return notifications
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ── Inventory endpoints ──────────────────────────────────────────────────────

@app.get("/api/inventory")
def get_inventory(
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1),
    search: str = "",
    subsidiary: str = "",
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    try:
        _, division_where, division_params = _require_scoped(authorization, "inventory", "view", "subsidiary")
        offset = (page - 1) * limit
        conditions: list[str] = []
        params: list[Any] = []
        if division_where:
            conditions.append(division_where)
            params.extend(division_params)
        if search:
            conditions.append("(display_name ILIKE %s OR item ILIKE %s OR location ILIKE %s OR inventory_number ILIKE %s)")
            sv = f"%{search}%"
            params.extend([sv, sv, sv, sv])
        if subsidiary:
            conditions.append("subsidiary = %s")
            params.append(subsidiary)
        where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
        total = int(run_query(f"SELECT COUNT(*) AS count FROM inventory_data{where}", params)[0]["count"])
        rows = run_query(f"SELECT * FROM inventory_data{where} ORDER BY item ASC LIMIT %s OFFSET %s", [*params, limit, offset])
        return {"data": rows, "total": total, "page": page, "totalPages": (total + limit - 1) // limit}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/inventory/subsidiaries")
def get_subsidiaries(authorization: Optional[str] = Header(default=None)) -> list[str]:
    try:
        _, division_where, division_params = _require_scoped(authorization, "inventory", "view", "subsidiary")
        where = " AND subsidiary IS NOT NULL AND subsidiary <> ''"
        if division_where:
            where = f" AND {division_where}{where}"
        return [
            r["subsidiary"]
            for r in run_query(
                f"SELECT DISTINCT subsidiary FROM inventory_data WHERE 1=1{where} ORDER BY subsidiary ASC",
                division_params,
            )
        ]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/inventory/export")
def export_inventory(subsidiary: str = "", authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    if not subsidiary:
        raise HTTPException(status_code=400, detail="subsidiary query param is required")
    try:
        _require_division_access(authorization, "inventory", "export", subsidiary)
        rows = run_query("SELECT * FROM inventory_data WHERE subsidiary = %s ORDER BY item ASC", [subsidiary])
        return {"data": rows, "total": len(rows)}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/inventory")
def add_inventory(body: dict[str, Any], authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        subsidiary = str(body.get("subsidiary") or "").strip()
        _require_division_access(authorization, "inventory", "add", subsidiary)
        keys = ["location", "agency_brand", "item", "display_name", "primary_units_type", "primary_stock_unit", "status", "sum_on_hand", "avg_cost", "total_cost", "subsidiary", "product_category", "product_segment", "inventory_number"]
        rows = run_query(
            "INSERT INTO inventory_data (location, agency_brand, item, display_name, primary_units_type, primary_stock_unit, status, sum_on_hand, avg_cost, total_cost, subsidiary, product_category, product_segment, inventory_number) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
            [body.get(k) for k in keys],
        )
        return rows[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.delete("/api/inventory/{item}")
def delete_inventory(item: str, authorization: Optional[str] = Header(default=None)) -> dict[str, str]:
    try:
        user = _require_permission(authorization, "inventory", "delete")
        existing = run_query("SELECT subsidiary FROM inventory_data WHERE item = %s LIMIT 1", [item])
        if existing:
            _assert_division_access(user, existing[0].get("subsidiary") or "", "Not authorized for this item's division")
        run_query("DELETE FROM inventory_data WHERE item = %s", [item], fetch=False)
        return {"message": "Record was deleted"}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ── Suppliers & Customers ─────────────────────────────────────────────────────
# NOTE: supplier_data/customer_data have no division/subsidiary column in the live
# schema, so — unlike inventory/sales/leads below — these two endpoints can only be
# permission-gated, not division-scoped. This is a known, documented limitation
# (see the production-readiness report), not an oversight.

@app.get("/api/suppliers")
def get_suppliers(authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "suppliers", "view")
        return run_query("SELECT * FROM supplier_data ORDER BY supplier_name ASC")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/suppliers")
def add_supplier(body: dict[str, Any], authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        _require_permission(authorization, "suppliers", "add")
        rows = run_query(
            "INSERT INTO supplier_data (supplier_name, supplier_email, supplier_phone) VALUES (%s, %s, %s) RETURNING *",
            [body.get("supplier_name"), body.get("supplier_email"), body.get("supplier_phone")],
        )
        return rows[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/customers")
def get_customers(authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "customers", "view")
        return run_query("SELECT * FROM customer_data ORDER BY customer_name ASC")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/customers")
def add_customer(body: dict[str, Any], authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        _require_permission(authorization, "customers", "add")
        rows = run_query(
            """
            INSERT INTO customer_data (customer_name, outlet_classification, email, phone, primary_contact)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING *
            """,
            [
                body.get("customer_name") or body.get("name"),
                body.get("outlet_classification"),
                body.get("email"),
                body.get("phone"),
                body.get("primary_contact"),
            ],
        )
        return rows[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/leads")
def create_lead(body: LeadCreateRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _require_permission(authorization, "leads", "add")
    try:
        rows = run_query(
            """
            INSERT INTO leads_data (lead_id, source, amount, status, created_by)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING id, lead_id, source, amount, status, created_by, created_at, updated_at
            """,
            [body.lead_id, body.source, body.amount, body.status, int(user.get("id") or 0) or None],
        )
        _log_activity(
            action="lead.created",
            actor_user_id=int(user.get("id") or 0),
            target_type="lead",
            target_id=body.lead_id,
            details={"source": body.source, "status": body.status},
        )
        return {"lead": rows[0]}
    except HTTPException:
        raise
    except Exception as exc:
        if "leads_data_lead_id_key" in str(exc):
            raise HTTPException(status_code=409, detail=f"Lead ID '{body.lead_id}' already exists") from exc
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/leads/opportunities")
def list_lead_opportunities(
    limit: int = Query(50, ge=1, le=200),
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    """Opportunity records created via POST /api/leads (leads_data) — a different,
    smaller table than the bulk-imported prospect directory served by GET /api/leads
    (tpc_leads)."""
    _require_permission(authorization, "leads", "view")
    rows = run_query(
        """
        SELECT id, lead_id, source, amount, status, created_by, created_at, updated_at
        FROM leads_data
        ORDER BY created_at DESC
        LIMIT %s
        """,
        [limit],
    )
    return {"leads": rows}


@app.get("/api/leads")
def get_leads(
    page: int = Query(1, ge=1),
    limit: int = Query(100, ge=1, le=1000),
    search: str = "",
    company_name: str = "",
    city: str = "",
    country: str = "",
    sector_industry: str = "",
    product_category: str = "",
    business_type: str = "",
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    try:
        _require_permission(authorization, "leads", "view")
        offset = (page - 1) * limit
        conditions: list[str] = []
        params: list[Any] = []
        if search:
            search_value = f"%{search}%"
            conditions.append(
                "(" \
                "company_name ILIKE %s OR contact_person ILIKE %s OR email ILIKE %s OR " \
                "email_alternate ILIKE %s OR phone ILIKE %s OR phone_alternate ILIKE %s OR " \
                "whatsapp ILIKE %s OR city ILIKE %s OR country ILIKE %s OR " \
                "sector_industry ILIKE %s OR product_category ILIKE %s OR " \
                "product_fit_use_case ILIKE %s OR business_type ILIKE %s" \
                ")"
            )
            params.extend([search_value] * 13)
        if company_name:
            conditions.append("company_name ILIKE %s")
            params.append(f"%{company_name}%")
        if city:
            conditions.append("city ILIKE %s")
            params.append(f"%{city}%")
        if country:
            conditions.append("country ILIKE %s")
            params.append(f"%{country}%")
        if sector_industry:
            conditions.append("sector_industry ILIKE %s")
            params.append(f"%{sector_industry}%")
        if product_category:
            conditions.append("product_category ILIKE %s")
            params.append(f"%{product_category}%")
        if business_type:
            conditions.append("business_type ILIKE %s")
            params.append(f"%{business_type}%")
        where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
        total = int(run_query(f"SELECT COUNT(*) AS count FROM tpc_leads{where}", params)[0]["count"])
        rows = run_query(
            f"""
            SELECT
                lead_id AS id,
                lead_id,
                company_name,
                contact_person,
                email,
                email_alternate,
                phone,
                phone_alternate,
                whatsapp,
                website,
                linkedin_url,
                city,
                country,
                sector_industry,
                product_category,
                product_fit_use_case,
                business_type
            FROM tpc_leads
            {where}
            ORDER BY lead_id DESC
            LIMIT %s OFFSET %s
            """,
            [*params, limit, offset],
        )
        return {"data": rows, "total": total, "page": page, "totalPages": (total + limit - 1) // limit}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/leads/filter-options")
def get_lead_filter_options(authorization: Optional[str] = Header(default=None)) -> dict[str, list[str]]:
    try:
        _require_permission(authorization, "leads", "view")
        company_names = run_query(
            "SELECT DISTINCT company_name AS value FROM tpc_leads WHERE company_name IS NOT NULL AND company_name <> '' ORDER BY value ASC"
        )
        cities = run_query(
            "SELECT DISTINCT city AS value FROM tpc_leads WHERE city IS NOT NULL AND city <> '' ORDER BY value ASC"
        )
        countries = run_query(
            "SELECT DISTINCT country AS value FROM tpc_leads WHERE country IS NOT NULL AND country <> '' ORDER BY value ASC"
        )
        sectors = run_query(
            "SELECT DISTINCT sector_industry AS value FROM tpc_leads WHERE sector_industry IS NOT NULL AND sector_industry <> '' ORDER BY value ASC"
        )
        categories = run_query(
            "SELECT DISTINCT product_category AS value FROM tpc_leads WHERE product_category IS NOT NULL AND product_category <> '' ORDER BY value ASC"
        )
        business_types = run_query(
            "SELECT DISTINCT business_type AS value FROM tpc_leads WHERE business_type IS NOT NULL AND business_type <> '' ORDER BY value ASC"
        )
        return {
            "company_names": [row["value"] for row in company_names],
            "cities": [row["value"] for row in cities],
            "countries": [row["value"] for row in countries],
            "sector_industries": [row["value"] for row in sectors],
            "product_categories": [row["value"] for row in categories],
            "business_types": [row["value"] for row in business_types],
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


def _normalize_lead_value(value: Any) -> str:
    return str(value or "").strip()


def _lead_key(row: dict[str, Any]) -> tuple[str, str, str, str]:
    return (
        _normalize_lead_value(row.get("company_name")).lower(),
        _normalize_lead_value(row.get("email")).lower(),
        _normalize_lead_value(row.get("phone")).lower(),
        _normalize_lead_value(row.get("website")).lower(),
    )


def _next_lead_id() -> int:
    rows = run_query("SELECT COALESCE(MAX(lead_id), 0) + 1 AS next_id FROM tpc_leads")
    return int(rows[0]["next_id"] if rows else 1)


@app.post("/api/leads/upload")
def upload_leads(body: dict[str, Any], authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        user = _require_permission(authorization, "leads", "add")
        records = body.get("records") or []
        if not isinstance(records, list):
            raise HTTPException(status_code=400, detail="records must be an array")

        existing_rows = run_query(
            """
            SELECT company_name, email, phone, website
            FROM tpc_leads
            """
        ) or []
        existing_keys = { _lead_key(row) for row in existing_rows }
        batch_keys: set[tuple[str, str, str, str]] = set()

        summary = {
            "total_records": len(records),
            "new_leads_added": 0,
            "duplicates_skipped": 0,
            "failed_records": 0,
        }
        inserted: list[dict[str, Any]] = []
        next_lead_id = _next_lead_id()

        for index, record in enumerate(records, start=1):
            try:
                if not isinstance(record, dict):
                    raise ValueError("Row is not an object")

                cleaned = {
                    "company_name": _normalize_lead_value(record.get("company_name")),
                    "contact_person": _normalize_lead_value(record.get("contact_person")),
                    "email": _normalize_lead_value(record.get("email")),
                    "email_alternate": _normalize_lead_value(record.get("email_alternate")),
                    "phone": _normalize_lead_value(record.get("phone")),
                    "phone_alternate": _normalize_lead_value(record.get("phone_alternate")),
                    "whatsapp": _normalize_lead_value(record.get("whatsapp")),
                    "website": _normalize_lead_value(record.get("website")),
                    "linkedin_url": _normalize_lead_value(record.get("linkedin_url")),
                    "city": _normalize_lead_value(record.get("city")),
                    "country": _normalize_lead_value(record.get("country")),
                    "sector_industry": _normalize_lead_value(record.get("sector_industry")),
                    "product_category": _normalize_lead_value(record.get("product_category")),
                    "product_fit_use_case": _normalize_lead_value(record.get("product_fit_use_case")),
                    "business_type": _normalize_lead_value(record.get("business_type")),
                }

                if not cleaned["company_name"]:
                    raise ValueError("company_name is required")

                lead_key = (
                    cleaned["company_name"].lower(),
                    cleaned["email"].lower(),
                    cleaned["phone"].lower(),
                    cleaned["website"].lower(),
                )
                if lead_key in existing_keys or lead_key in batch_keys:
                    summary["duplicates_skipped"] += 1
                    continue

                batch_keys.add(lead_key)
                provided_lead_id = record.get("lead_id")
                if provided_lead_id is not None and str(provided_lead_id).strip().isdigit():
                    lead_id_value = int(str(provided_lead_id).strip())
                else:
                    lead_id_value = next_lead_id
                    next_lead_id += 1
                inserted_rows = run_query(
                    """
                    INSERT INTO tpc_leads
                        (lead_id, company_name, contact_person, email, email_alternate, phone, phone_alternate,
                         whatsapp, website, linkedin_url, city, country, sector_industry,
                         product_category, product_fit_use_case, business_type)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    RETURNING lead_id, company_name, email, phone, website
                    """,
                    [
                        lead_id_value,
                        cleaned["company_name"],
                        cleaned["contact_person"],
                        cleaned["email"],
                        cleaned["email_alternate"],
                        cleaned["phone"],
                        cleaned["phone_alternate"],
                        cleaned["whatsapp"],
                        cleaned["website"],
                        cleaned["linkedin_url"],
                        cleaned["city"],
                        cleaned["country"],
                        cleaned["sector_industry"],
                        cleaned["product_category"],
                        cleaned["product_fit_use_case"],
                        cleaned["business_type"],
                    ],
                )
                if inserted_rows:
                    inserted.append(inserted_rows[0])
                    summary["new_leads_added"] += 1
                    existing_keys.add(lead_key)
            except Exception:
                summary["failed_records"] += 1

        return {"summary": summary, "inserted": inserted}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ── Dashboard ─────────────────────────────────────────────────────────────────

@app.get("/api/dashboard/subsidiary-onhand")
def get_subsidiary_onhand(authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _, division_where, division_params = _require_scoped(authorization, "dashboard", "view", "subsidiary")
        where = " AND subsidiary IS NOT NULL AND subsidiary <> ''"
        if division_where:
            where = f" AND {division_where}{where}"
        rows = run_query(
            f"SELECT subsidiary, SUM(COALESCE(safe_numeric(sum_on_hand::text), 0)) AS total_on_hand FROM inventory_data WHERE 1=1{where} GROUP BY subsidiary ORDER BY total_on_hand DESC",
            division_params,
        )
        return [{"subsidiary": r["subsidiary"], "total_on_hand": float(r["total_on_hand"] or 0)} for r in rows]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/dashboard-stats")
def get_dashboard_stats(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        _, division_where, division_params = _require_scoped(authorization, "dashboard", "view", "subsidiary")
        where = f" WHERE {division_where}" if division_where else ""
        and_where = f" AND {division_where}" if division_where else ""
        tv   = run_query(f"SELECT SUM(safe_numeric(total_cost)) AS total FROM inventory_data{where}", division_params)[0]["total"]
        tu   = run_query(f"SELECT SUM(safe_numeric(sum_on_hand)) AS total FROM inventory_data{where}", division_params)[0]["total"]
        loc  = run_query(f"SELECT COUNT(DISTINCT location) AS count FROM inventory_data{where}", division_params)[0]["count"]
        ls   = run_query(f"SELECT COUNT(*) AS count FROM inventory_data WHERE safe_numeric(sum_on_hand) < 10{and_where}", division_params)[0]["count"]
        tvi  = run_query(f"SELECT item, display_name, inventory_number, location, safe_numeric(total_cost) AS val FROM inventory_data{where} ORDER BY val DESC NULLS LAST LIMIT 5", division_params)
        tqi  = run_query(f"SELECT item, display_name, primary_units_type, agency_brand, safe_numeric(sum_on_hand) AS qty FROM inventory_data{where} ORDER BY qty DESC NULLS LAST LIMIT 5", division_params)
        return {"totalValue": float(tv or 0), "totalUnits": float(tu or 0), "activeLocations": int(loc or 0), "lowStockAlerts": int(ls or 0), "topValueItems": tvi, "topQuantities": tqi}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/dashboard/filter-options")
def get_filter_options(authorization: Optional[str] = Header(default=None)) -> dict[str, list[str]]:
    try:
        _, division_where, division_params = _require_scoped(authorization, "dashboard", "view", "subsidiary")
        and_where = f" AND {division_where}" if division_where else ""
        cats   = run_query(f"SELECT DISTINCT product_category AS val FROM inventory_data WHERE product_category IS NOT NULL AND product_category <> ''{and_where} ORDER BY val ASC", division_params)
        brands = run_query(f"SELECT DISTINCT agency_brand AS val FROM inventory_data WHERE agency_brand IS NOT NULL AND agency_brand <> ''{and_where} ORDER BY val ASC", division_params)
        subs   = run_query(f"SELECT DISTINCT subsidiary AS val FROM inventory_data WHERE subsidiary IS NOT NULL AND subsidiary <> ''{and_where} ORDER BY val ASC", division_params)
        return {"categories": [r["val"] for r in cats], "brands": [r["val"] for r in brands], "subsidiaries": [r["val"] for r in subs]}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/dashboard/breakdown")
def get_breakdown(categories: Optional[str] = None, brands: Optional[str] = None, subsidiaries: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    n = "COALESCE(safe_numeric(total_cost::text), 0)"
    u = "COALESCE(safe_numeric(sum_on_hand::text), 0)"
    try:
        _, division_where, division_params = _require_scoped(authorization, "dashboard", "view", "subsidiary")
        conds: list[str] = []
        params: list[Any] = []
        if division_where:
            conds.append(division_where)
            params.extend(division_params)
        if categories:
            v = [x for x in categories.split(",") if x]
            if v: conds.append("product_category = ANY(%s)"); params.append(v)
        if brands:
            v = [x for x in brands.split(",") if x]
            if v: conds.append("agency_brand = ANY(%s)"); params.append(v)
        if subsidiaries:
            v = [x for x in subsidiaries.split(",") if x]
            if v: conds.append("subsidiary = ANY(%s)"); params.append(v)
        where = f"WHERE {' AND '.join(conds)}" if conds else ""
        bc  = run_query(f"SELECT product_category AS label, SUM({n}) AS total_value, SUM({u}) AS total_units FROM inventory_data {where} GROUP BY product_category ORDER BY total_value DESC NULLS LAST LIMIT 15", params)
        bb  = run_query(f"SELECT agency_brand AS label, SUM({n}) AS total_value, SUM({u}) AS total_units FROM inventory_data {where} GROUP BY agency_brand ORDER BY total_value DESC NULLS LAST LIMIT 15", params)
        bs  = run_query(f"SELECT subsidiary AS label, SUM({n}) AS total_value, SUM({u}) AS total_units FROM inventory_data {where} GROUP BY subsidiary ORDER BY total_value DESC NULLS LAST", params)
        tot = run_query(f"SELECT SUM({n}) AS total_value, SUM({u}) AS total_units, COUNT(*) AS total_items FROM inventory_data {where}", params)[0]
        def fmt(rows): return [{"label": r.get("label") or "Unknown", "total_value": float(r.get("total_value") or 0), "total_units": float(r.get("total_units") or 0)} for r in rows]
        return {"byCategory": fmt(bc), "byBrand": fmt(bb), "bySubsidiary": fmt(bs), "totalValue": float(tot.get("total_value") or 0), "totalUnits": float(tot.get("total_units") or 0), "totalItems": int(tot.get("total_items") or 0)}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ── Sales endpoints ───────────────────────────────────────────────────────────

_SA = "COALESCE(safe_numeric(amount), 0)"
_SQ = "COALESCE(safe_numeric(qty), 0)"

# Known brand typo corrections
_BRAND_FIXES: dict[str, str] = {
    "ENERGIER": "ENERGIZER",
    "ENERGIER-PROMO": "ENERGIZER-PROMO",
}

def _clean_division(raw: str) -> str:
    """Strip stray ? chars, remove encoding artifacts, trim to first meaningful segment."""
    if not raw:
        return "Unknown"
    import re as _re
    # Replace common encoding artifacts and question marks
    cleaned = _re.sub(r"[?\u00ef\u00bf\u00bd\ufffd]", "", raw).strip()
    # Take the part before the first ':' if present (e.g. "S01 : Electronics")
    cleaned = cleaned.split(":")[0].strip()
    # Collapse multiple spaces
    cleaned = _re.sub(r"\s{2,}", " ", cleaned)
    return cleaned[:50] if cleaned else "Unknown"


def _clean_rep(raw: str) -> str:
    """
    Extract the human-readable name part.
    Handles formats like:
      'EMP001 - John Doe'
      'Comme Employee UAE - John Doe'
      'John Doe'
    """
    if not raw:
        return "Unknown"
    parts = [p.strip() for p in raw.split(" - ")]
    # Return the last non-empty part that looks like a name (not a pure ID)
    for part in reversed(parts):
        if part and not part.replace("-", "").replace("_", "").isnumeric():
            return part
    return raw.strip()[:60]


def _clean_brand(raw: str) -> str:
    if not raw:
        return "Unknown"
    cleaned = raw.strip()
    return _BRAND_FIXES.get(cleaned.upper(), cleaned)


# NOTE: sales_data.division is a product/business-segment code (e.g. "S15-INDUSTRIAL-MRO"),
# a completely different taxonomy from inventory_data.subsidiary (the company/legal-entity
# names that user.divisions is built from — confirmed zero overlap between the two sets
# against the live data). Filtering sales rows using the subsidiary-based division list
# would silently return zero rows for every division-restricted user instead of their real
# sales data, so sales access below is permission-gated only, same as suppliers/customers —
# a documented limitation, not an oversight.
def _sw(p: dict[str, Any]) -> tuple[str, list[Any]]:
    conds, vals = [], []
    if p.get("year"):       conds.append("RIGHT(sales_date, 4) = %s"); vals.append(p["year"])
    if p.get("month"):      conds.append("sales_month = %s");          vals.append(p["month"])
    if p.get("division"):   conds.append("division = %s");             vals.append(p["division"])
    if p.get("salesperson"): conds.append("salesperson = %s");         vals.append(p["salesperson"])
    if p.get("brand"):      conds.append("brand = %s");                vals.append(p["brand"])
    if p.get("search"):
        conds.append("(document_no ILIKE %s OR item ILIKE %s OR item_memo ILIKE %s OR salesperson ILIKE %s)")
        sv = f"%{p['search']}%"; vals.extend([sv, sv, sv, sv])
    return (f"WHERE {' AND '.join(conds)}" if conds else ""), vals


@app.get("/api/sales/filter-options")
def sales_filter_options(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> dict[str, list[str]]:
    try:
        _require_permission(authorization, "sales", "view")
        context = {
            "year": year,
            "month": month,
            "division": division,
            "salesperson": salesperson,
            "brand": brand,
            "search": search,
        }

        def with_filters(exclude: set[str]) -> tuple[str, list[Any]]:
            params = {k: v for k, v in context.items() if k not in exclude}
            return _sw(params)

        y_where, y_vals = with_filters({"year"})
        m_where, m_vals = with_filters({"month"})
        d_where, d_vals = with_filters({"division"})
        s_where, s_vals = with_filters({"salesperson"})
        b_where, b_vals = with_filters({"brand"})

        return {
            "years":       [r["val"] for r in run_query(f"SELECT DISTINCT RIGHT(sales_date, 4) AS val FROM sales_data {y_where} AND sales_date IS NOT NULL AND sales_date <> '' ORDER BY val DESC" if y_where else "SELECT DISTINCT RIGHT(sales_date, 4) AS val FROM sales_data WHERE sales_date IS NOT NULL AND sales_date <> '' ORDER BY val DESC", y_vals)],
            "months":      [r["val"] for r in run_query(f"SELECT DISTINCT sales_month AS val FROM sales_data {m_where} AND sales_month IS NOT NULL AND sales_month <> '' ORDER BY val ASC" if m_where else "SELECT DISTINCT sales_month AS val FROM sales_data WHERE sales_month IS NOT NULL AND sales_month <> '' ORDER BY val ASC", m_vals)],
            "divisions":   [r["val"] for r in run_query(f"SELECT DISTINCT division AS val FROM sales_data {d_where} AND division IS NOT NULL AND division <> '' ORDER BY val ASC" if d_where else "SELECT DISTINCT division AS val FROM sales_data WHERE division IS NOT NULL AND division <> '' ORDER BY val ASC", d_vals)],
            "salespersons":[r["val"] for r in run_query(f"SELECT DISTINCT salesperson AS val FROM sales_data {s_where} AND salesperson IS NOT NULL AND salesperson <> '' ORDER BY val ASC" if s_where else "SELECT DISTINCT salesperson AS val FROM sales_data WHERE salesperson IS NOT NULL AND salesperson <> '' ORDER BY val ASC", s_vals)],
            "brands":      [r["val"] for r in run_query(f"SELECT DISTINCT brand AS val FROM sales_data {b_where} AND brand IS NOT NULL AND brand <> '' ORDER BY val ASC" if b_where else "SELECT DISTINCT brand AS val FROM sales_data WHERE brand IS NOT NULL AND brand <> '' ORDER BY val ASC", b_vals)],
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales")
def sales_table(page: int = Query(1, ge=1), limit: int = Query(25, ge=1), year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        _require_permission(authorization, "sales", "view")
        offset = (page - 1) * limit
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        rows  = run_query(f"SELECT sales_date, sales_month, document_no, transaction_type, item, item_memo, qty, amount, salesperson, division, brand FROM sales_data {where} ORDER BY sales_date DESC, document_no ASC LIMIT %s OFFSET %s", [*vals, limit, offset])
        total = int(run_query(f"SELECT COUNT(*) AS count FROM sales_data {where}", vals)[0]["count"])
        return {"rows": rows, "total": total, "page": page, "limit": limit}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/kpis")
def sales_kpis(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        row = run_query(f"SELECT SUM({_SA}) AS total_amount, SUM({_SQ}) AS total_qty, COUNT(*) AS total_transactions, COUNT(DISTINCT document_no) AS unique_docs FROM sales_data {where}", vals)[0]
        return {"totalAmount": float(row.get("total_amount") or 0), "totalQty": float(row.get("total_qty") or 0), "totalTransactions": int(row.get("total_transactions") or 0), "uniqueDocs": int(row.get("unique_docs") or 0)}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/monthly-trend")
def sales_monthly_trend(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        rows = run_query(f"SELECT sales_month AS month, SUM({_SA}) AS amount, COUNT(*) AS transactions FROM sales_data {where} GROUP BY sales_month ORDER BY MIN(TO_DATE('01-' || sales_month, 'DD-Mon-YY')) ASC", vals)
        return [{"month": r["month"], "amount": float(r["amount"] or 0), "transactions": int(r["transactions"] or 0)} for r in rows]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/by-division")
def sales_by_division(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        rows = run_query(f"SELECT division, SUM({_SA}) AS amount, SUM({_SQ}) AS qty, COUNT(*) AS transactions FROM sales_data {where} GROUP BY division ORDER BY amount DESC LIMIT 20", vals)
        # Merge rows that map to the same cleaned division name
        merged: dict[str, dict] = {}
        for r in rows:
            key = _clean_division(r.get("division") or "")
            if key in merged:
                merged[key]["amount"]       += float(r["amount"] or 0)
                merged[key]["qty"]          += float(r["qty"] or 0)
                merged[key]["transactions"] += int(r["transactions"] or 0)
            else:
                merged[key] = {
                    "division": key,
                    "raw_division": r.get("division") or "",
                    "amount": float(r["amount"] or 0),
                    "qty": float(r["qty"] or 0),
                    "transactions": int(r["transactions"] or 0),
                }
        result = sorted(merged.values(), key=lambda x: x["amount"], reverse=True)
        return result
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/by-rep")
def sales_by_rep(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        rows = run_query(f"SELECT salesperson, SUM({_SA}) AS amount, SUM({_SQ}) AS qty, COUNT(*) AS transactions FROM sales_data {where} GROUP BY salesperson ORDER BY amount DESC LIMIT 10", vals)
        return [
            {
                "salesperson": _clean_rep(r.get("salesperson") or ""),
                "raw_salesperson": r.get("salesperson") or "",
                "amount": float(r["amount"] or 0),
                "qty": float(r["qty"] or 0),
                "transactions": int(r["transactions"] or 0),
            }
            for r in rows
        ]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/by-brand")
def sales_by_brand(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        comb = f"{where} AND brand IS NOT NULL AND brand <> ''" if where else "WHERE brand IS NOT NULL AND brand <> ''"
        rows = run_query(f"SELECT brand, SUM({_SA}) AS amount, SUM({_SQ}) AS qty, COUNT(*) AS transactions FROM sales_data {comb} GROUP BY brand ORDER BY amount DESC LIMIT 10", vals)
        return [
            {
                "brand": _clean_brand(r.get("brand") or ""),
                "amount": float(r["amount"] or 0),
                "qty": float(r["qty"] or 0),
                "transactions": int(r["transactions"] or 0),
            }
            for r in rows
        ]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/top-items")
def sales_top_items(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        rows = run_query(f"SELECT item, item_memo, SUM({_SA}) AS amount, SUM({_SQ}) AS qty FROM sales_data {where} GROUP BY item, item_memo ORDER BY amount DESC LIMIT 10", vals)
        return [{"item": r.get("item") or r.get("item_memo") or "Unknown", "label": (r.get("item_memo") or r.get("item") or "Unknown")[:40], "amount": float(r.get("amount") or 0), "qty": float(r.get("qty") or 0)} for r in rows]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


try:
    from routers import admin as admin_routes, agents as agents_routes, auth as auth_routes, chat as chat_routes, inventory as inventory_routes
except ModuleNotFoundError:
    from server.routers import admin as admin_routes, agents as agents_routes, auth as auth_routes, chat as chat_routes, inventory as inventory_routes

import sys

_handlers = sys.modules[__name__]
for _router_module in (auth_routes, chat_routes, agents_routes, admin_routes, inventory_routes):
    _router_module.register(_handlers)

_router_endpoints = {
    route.endpoint
    for _router_module in (auth_routes, chat_routes, agents_routes, admin_routes, inventory_routes)
    for route in _router_module.router.routes
}
app.router.routes[:] = [
    route for route in app.router.routes
    if getattr(route, "endpoint", None) not in _router_endpoints
]
for _router_module in (auth_routes, chat_routes, agents_routes, admin_routes, inventory_routes):
    app.include_router(_router_module.router)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=int(os.getenv("PORT", "8000")), reload=True)
