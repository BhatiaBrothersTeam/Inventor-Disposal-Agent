import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
import logging
from typing import Any, Optional

import bcrypt
import jwt
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.requests import Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, field_validator

try:
    from server.db import run_query
    from server.db import DatabaseUnavailableError
    from server import db
except ModuleNotFoundError:
    from db import run_query
    from db import DatabaseUnavailableError
    import db

try:
    from agents.orchestrator import run_orchestrator
    from agents.classification import classify_inventory_record, classify_sku
    from agents.strategy import generate_strategy, run_weekly_strategy
    from agents.execution import generate_execution_plan, run_execution_batch
    from agents.responsibilities import build_marketplace_recommendation_agent, build_responsibility_bundle
except ModuleNotFoundError:
    from server.agents.orchestrator import run_orchestrator
    from server.agents.classification import classify_inventory_record, classify_sku
    from server.agents.strategy import generate_strategy, run_weekly_strategy
    from server.agents.execution import generate_execution_plan, run_execution_batch
    from server.agents.responsibilities import build_marketplace_recommendation_agent, build_responsibility_bundle

load_dotenv(dotenv_path=Path(__file__).resolve().parent / ".env")
logger = logging.getLogger(__name__)

app = FastAPI(title="Inventory Backend API", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

JWT_SECRET = (os.getenv("JWT_SECRET") or "").strip()
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_MINUTES = int(os.getenv("JWT_EXPIRE_MINUTES", "120"))

if not JWT_SECRET:
    raise RuntimeError("JWT_SECRET is required in server/.env")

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
    "notifications",
    "settings",
    "system_settings",
    "user_management",
    "search",
    "profile",
]

_ALLOWED_USER_ROLES = {"admin", "manager", "operator", "viewer"}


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
    permission_key = f"{module}.{action}".lower()
    user_permissions = set(user.get("permissions") or [])
    return permission_key in user_permissions


def _require_permission(authorization: Optional[str], module: str, action: str) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    if not _user_has_permission(user, module, action):
        raise HTTPException(status_code=403, detail=f"Missing permission: {module}.{action}")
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


def _hash_password(raw: str) -> str:
    return bcrypt.hashpw(raw.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def _verify_password(raw: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(raw.encode("utf-8"), password_hash.encode("utf-8"))
    except Exception:
        return False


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
        "role": user.get("role", "user"),
        "is_active": bool(user.get("is_active", True)),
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
        "exp": int(expires_at.timestamp()),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def _find_user_by_email(email: str) -> Optional[dict[str, Any]]:
    rows = run_query(
        "SELECT id, name, phone, email, designation, role, password_hash, is_active FROM users WHERE lower(email) = lower(%s) LIMIT 1",
        [email],
    )
    return rows[0] if rows else None


def _find_user_by_id(user_id: int) -> Optional[dict[str, Any]]:
    rows = run_query(
        "SELECT id, name, phone, email, designation, role, password_hash, is_active FROM users WHERE id = %s LIMIT 1",
        [user_id],
    )
    return rows[0] if rows else None


def _validate_token(token: str) -> Optional[dict[str, Any]]:
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        user_id = int(payload.get("sub", 0))
        if user_id <= 0:
            return None
        return _find_user_by_id(user_id)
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

_CREATE_TABLES_SQL = """
CREATE TABLE IF NOT EXISTS conversation_logs (
    id             SERIAL PRIMARY KEY,
    role           VARCHAR(20)  NOT NULL,
    content        TEXT,
    agent_response JSONB,
    created_at     TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sku_classification (
    id             SERIAL PRIMARY KEY,
    sku            VARCHAR(200),
    item_name      TEXT,
    classification VARCHAR(50),
    priority_score NUMERIC,
    age_bucket     VARCHAR(50),
    classified_at  TIMESTAMP DEFAULT NOW(),
    metadata       JSONB
);

CREATE TABLE IF NOT EXISTS sku_strategy (
    id                  SERIAL PRIMARY KEY,
    sku                 VARCHAR(200),
    item_name           TEXT,
    strategy            VARCHAR(100),
    discount_band       VARCHAR(100),
    urgency             VARCHAR(50),
    escalation          VARCHAR(100),
    expected_recovery   NUMERIC,
    marketplaces        JSONB,
    action_steps        JSONB,
    reasoning           TEXT,
    full_output         JSONB,
    created_at          TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
    id             SERIAL PRIMARY KEY,
    name           VARCHAR(120) NOT NULL,
    phone          VARCHAR(40),
    email          VARCHAR(255) NOT NULL UNIQUE,
    designation    VARCHAR(120) NOT NULL DEFAULT 'Operator',
    role           VARCHAR(40) NOT NULL DEFAULT 'user',
    password_hash  TEXT NOT NULL,
    is_active      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_permissions (
    id             SERIAL PRIMARY KEY,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_name    VARCHAR(80) NOT NULL,
    can_view       BOOLEAN NOT NULL DEFAULT FALSE,
    can_add        BOOLEAN NOT NULL DEFAULT FALSE,
    can_edit       BOOLEAN NOT NULL DEFAULT FALSE,
    can_delete     BOOLEAN NOT NULL DEFAULT FALSE,
    can_export     BOOLEAN NOT NULL DEFAULT FALSE,
    can_approve    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at     TIMESTAMP DEFAULT NOW(),
    updated_at     TIMESTAMP DEFAULT NOW(),
    UNIQUE(user_id, module_name)
);

CREATE TABLE IF NOT EXISTS system_settings (
    key            VARCHAR(120) PRIMARY KEY,
    value          JSONB NOT NULL,
    updated_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at     TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS activity_logs (
    id             SERIAL PRIMARY KEY,
    action         VARCHAR(120) NOT NULL,
    actor_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    target_type    VARCHAR(80) NOT NULL,
    target_id      VARCHAR(120),
    details        JSONB,
    created_at     TIMESTAMP DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(40);
ALTER TABLE users ADD COLUMN IF NOT EXISTS designation VARCHAR(120) NOT NULL DEFAULT 'Operator';
ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(40) NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_user_permissions_user_id ON user_permissions(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON activity_logs(created_at DESC);
"""


@app.on_event("startup")
def startup_event() -> None:
    try:
        db.init_db()
        run_query(_CREATE_TABLES_SQL, fetch=False)
    except DatabaseUnavailableError as exc:
        logger.warning("Starting API without database connectivity: %s", exc)


@app.on_event("shutdown")
def shutdown_event() -> None:
    db.close_db()


# ── Pydantic models ──────────────────────────────────────────────────────────

class ChatRequest(BaseModel):
    messages: list[dict[str, Any]]


class LoginRequest(BaseModel):
    email: str
    password: str

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not _EMAIL_RE.match(normalized):
            raise ValueError("Enter a valid email address")
        return normalized

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str) -> str:
        if len(value) < 8:
            raise ValueError("Password must be at least 8 characters")
        return value


class ClassifyRequest(BaseModel):
    sku: str


class BrandClassifyRequest(BaseModel):
    brand: str


class SubsidiaryClassifyRequest(BaseModel):
    subsidiary: str


class StrategyRequest(BaseModel):
    classification: dict[str, Any]


class ExecuteRequest(BaseModel):
    classification: dict[str, Any]
    strategy: dict[str, Any]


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


# ── Agent endpoints ──────────────────────────────────────────────────────────

@app.post("/api/register")
def register() -> dict[str, Any]:
    raise HTTPException(status_code=403, detail="Self-registration is disabled. Contact an administrator.")


@app.post("/api/login")
def login(body: LoginRequest) -> dict[str, Any]:
    user = _find_user_by_email(body.email)
    if not user or not _verify_password(body.password, str(user.get("password_hash", ""))):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    token = _create_access_token(user)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": _public_user(user),
    }


@app.get("/api/me")
def get_me(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    return {"user": user}


@app.get("/api/auth/me")
def get_me_legacy(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    user = _get_user_from_auth_header(authorization)
    return {"user": user}

@app.post("/api/chat")
def chat(body: ChatRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_permission(authorization, "ai_assistant", "view")
    if not body.messages:
        raise HTTPException(status_code=400, detail="messages array is required")
    try:
        return run_orchestrator(body.messages)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/classify")
def classify(body: ClassifyRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_permission(authorization, "classification_agent", "add")
    if not body.sku.strip():
        raise HTTPException(status_code=400, detail="sku is required")
    try:
        result = classify_sku(body.sku)
        if "error" in result:
            # Keep response 200 so frontend can render a user-friendly empty-state
            # instead of surfacing a hard route-level 404 failure.
            return {
                "error": result["error"],
                "suggestions": result.get("suggestions", []),
                "sku": body.sku,
            }
        metadata_payload = json.dumps({
            "metrics":      result.get("metrics"),
            "data_quality": result.get("data_quality"),
            "reasoning":    result.get("reasoning"),
            "division":     result.get("division"),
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
        return {**result, "saved_record": saved_rows[0] if saved_rows else None}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/classify/brand")
def classify_brand(body: BrandClassifyRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_permission(authorization, "classification_agent", "add")
    brand = body.brand.strip()
    if not brand:
        raise HTTPException(status_code=400, detail="brand is required")
    try:
        where_clause = ""
        params: list[Any] = []
        if brand.lower() != "all":
            where_clause = "WHERE LOWER(COALESCE(agency_brand, '')) = LOWER(%s)"
            params.append(brand)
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
    _require_permission(authorization, "classification_agent", "add")
    subsidiary = body.subsidiary.strip()
    if not subsidiary:
        raise HTTPException(status_code=400, detail="subsidiary is required")
    try:
        where_clause = ""
        params: list[Any] = []
        if subsidiary.lower() != "all":
            where_clause = "WHERE LOWER(COALESCE(subsidiary, '')) = LOWER(%s)"
            params.append(subsidiary)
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
    _require_permission(authorization, "strategy_agent", "add")
    _validate_classification(body.classification)
    try:
        result = generate_strategy(body.classification)
        sku = body.classification.get("sku") or body.classification.get("inventory_number") or ""
        item_name = body.classification.get("display_name") or body.classification.get("item_name") or ""
        dr = result.get("discount_range", {})
        discount_band = (
            result.get("discount_band")
            or result.get("new_discount_band")
            or (f"{dr.get('min_percent','')}-{dr.get('max_percent','')}%" if dr else None)
        )
        saved_rows = run_query(
            """INSERT INTO sku_strategy
               (sku, item_name, strategy, discount_band, urgency, escalation,
                expected_recovery, marketplaces, action_steps, reasoning, full_output)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
            [
                sku,
                item_name,
                result.get("strategy") or result.get("new_assigned_strategy"),
                discount_band,
                result.get("urgency"),
                result.get("escalation"),
                result.get("expected_recovery_percent"),
                json.dumps(result.get("new_marketplaces") or result.get("marketplaces") or []),
                json.dumps(result.get("action_steps") or []),
                result.get("reasoning"),
                json.dumps(result),
            ],
        )
        return {**result, "saved_record": saved_rows[0] if saved_rows else None}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/execute")
def execute(body: ExecuteRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_permission(authorization, "execution_agent", "add")
    _validate_classification(body.classification)
    try:
        return generate_execution_plan(body.classification, body.strategy)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/responsibilities")
def responsibilities(body: ResponsibilityRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_permission(authorization, "ai_assistant", "view")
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
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/marketplace-recommendation")
def marketplace_recommendation(body: ResponsibilityRequest, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_permission(authorization, "ai_assistant", "view")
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
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/users")
def list_users(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    _require_admin(authorization)
    rows = run_query(
        """
        SELECT id, name, phone, email, designation, role, is_active, created_at, updated_at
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
        INSERT INTO users (name, phone, email, designation, role, password_hash, is_active, updated_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s, NOW())
        RETURNING id, name, phone, email, designation, role, is_active, created_at, updated_at
        """,
        [body.name, body.phone, body.email, body.designation, body.role, _hash_password(body.password), body.is_active],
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
                is_active = %s, password_hash = %s, updated_at = NOW()
            WHERE id = %s
            """,
            [body.name, body.phone, body.email, body.designation, body.role, body.is_active, _hash_password(body.password), user_id],
            fetch=False,
        )
    else:
        run_query(
            """
            UPDATE users
            SET name = %s, phone = %s, email = %s, designation = %s, role = %s,
                is_active = %s, updated_at = NOW()
            WHERE id = %s
            """,
            [body.name, body.phone, body.email, body.designation, body.role, body.is_active, user_id],
            fetch=False,
        )

    _upsert_user_permissions(user_id, [p.model_dump() for p in body.permissions])
    rows = run_query(
        """
        SELECT id, name, phone, email, designation, role, is_active, created_at, updated_at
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


@app.get("/api/users/{user_id}/password")
def get_user_password(user_id: int, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    admin_user = _require_admin(authorization)
    rows = run_query(
        """
        SELECT id, email, password_hash
        FROM users
        WHERE id = %s
        LIMIT 1
        """,
        [user_id],
    )
    if not rows:
        raise HTTPException(status_code=404, detail="User not found")
    record = rows[0]
    _log_activity(
        action="user.password_viewed",
        actor_user_id=int(admin_user.get("id") or 0),
        target_type="user",
        target_id=str(record.get("id")),
        details={"email": record.get("email")},
    )
    return {
        "user_id": record.get("id"),
        "email": record.get("email"),
        "password": record.get("password_hash"),
        "password_type": "bcrypt_hash",
    }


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
        _require_permission(authorization, "notifications", "view")
        notifications: list[dict[str, Any]] = []
        nid = 1

        # 1. MIRF-flagged SKUs (stock cover = 0, no inbound PO)
        mirf_rows = run_query(
            """
            SELECT sku, classification, priority_score, classified_at
            FROM sku_classification
            WHERE metadata->>'mirf_flag' = 'true'
            ORDER BY classified_at DESC
            LIMIT 10
            """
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
            """
            SELECT sku, priority_score, classified_at
            FROM sku_classification
            WHERE classification ILIKE '%dead%'
              AND classified_at >= NOW() - INTERVAL '30 days'
            ORDER BY priority_score DESC NULLS LAST
            LIMIT 10
            """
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
            """
            SELECT sku, classification, priority_score, classified_at
            FROM sku_classification
            WHERE priority_score >= 75
            ORDER BY priority_score DESC
            LIMIT 8
            """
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
            """
            SELECT item, display_name, subsidiary, total_cost
            FROM inventory_data
            WHERE CAST(REGEXP_REPLACE(COALESCE(sum_on_hand::text,'0'),'[^0-9.]','','g') AS NUMERIC) = 0
              AND CAST(REGEXP_REPLACE(COALESCE(total_cost::text,'0'),'[^0-9.]','','g') AS NUMERIC) > 0
            ORDER BY CAST(REGEXP_REPLACE(COALESCE(total_cost::text,'0'),'[^0-9.]','','g') AS NUMERIC) DESC
            LIMIT 5
            """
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
            """
            SELECT item, display_name, sum_on_hand, subsidiary
            FROM inventory_data
            WHERE CAST(REGEXP_REPLACE(COALESCE(sum_on_hand::text,'0'),'[^0-9.]','','g') AS NUMERIC) > 0
              AND CAST(REGEXP_REPLACE(COALESCE(sum_on_hand::text,'0'),'[^0-9.]','','g') AS NUMERIC) < 10
            ORDER BY CAST(REGEXP_REPLACE(COALESCE(total_cost::text,'0'),'[^0-9.]','','g') AS NUMERIC) DESC
            LIMIT 5
            """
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
            """
            SELECT sku, classification, classified_at
            FROM sku_classification
            WHERE classified_at >= NOW() - INTERVAL '7 days'
            ORDER BY classified_at DESC
            LIMIT 5
            """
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
        _require_permission(authorization, "inventory", "view")
        offset = (page - 1) * limit
        conditions: list[str] = []
        params: list[Any] = []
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
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/inventory/subsidiaries")
def get_subsidiaries(authorization: Optional[str] = Header(default=None)) -> list[str]:
    try:
        _require_permission(authorization, "inventory", "view")
        return [r["subsidiary"] for r in run_query("SELECT DISTINCT subsidiary FROM inventory_data WHERE subsidiary IS NOT NULL AND subsidiary <> '' ORDER BY subsidiary ASC")]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/inventory/export")
def export_inventory(subsidiary: str = "", authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    if not subsidiary:
        raise HTTPException(status_code=400, detail="subsidiary query param is required")
    try:
        _require_permission(authorization, "inventory", "export")
        rows = run_query("SELECT * FROM inventory_data WHERE subsidiary = %s ORDER BY item ASC", [subsidiary])
        return {"data": rows, "total": len(rows)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/inventory")
def add_inventory(body: dict[str, Any], authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        _require_permission(authorization, "inventory", "add")
        keys = ["location", "agency_brand", "item", "display_name", "primary_units_type", "primary_stock_unit", "status", "sum_on_hand", "avg_cost", "total_cost", "subsidiary", "product_category", "product_segment", "inventory_number"]
        rows = run_query(
            "INSERT INTO inventory_data (location, agency_brand, item, display_name, primary_units_type, primary_stock_unit, status, sum_on_hand, avg_cost, total_cost, subsidiary, product_category, product_segment, inventory_number) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
            [body.get(k) for k in keys],
        )
        return rows[0]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.delete("/api/inventory/{item}")
def delete_inventory(item: str, authorization: Optional[str] = Header(default=None)) -> dict[str, str]:
    try:
        _require_permission(authorization, "inventory", "delete")
        run_query("DELETE FROM inventory_data WHERE item = %s", [item], fetch=False)
        return {"message": "Record was deleted"}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ── Suppliers & Customers ─────────────────────────────────────────────────────

@app.get("/api/suppliers")
def get_suppliers(authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "suppliers", "view")
        return run_query("SELECT * FROM supplier_data ORDER BY supplier_name ASC")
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
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/customers")
def get_customers(authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "customers", "view")
        return run_query("SELECT * FROM customer_data ORDER BY customer_name ASC")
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
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ── Dashboard ─────────────────────────────────────────────────────────────────

@app.get("/api/dashboard/subsidiary-onhand")
def get_subsidiary_onhand(authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "dashboard", "view")
        rows = run_query("SELECT subsidiary, SUM(CAST(REGEXP_REPLACE(COALESCE(sum_on_hand::text,'0'),'[^0-9.]','','g') AS NUMERIC)) AS total_on_hand FROM inventory_data WHERE subsidiary IS NOT NULL AND subsidiary <> '' GROUP BY subsidiary ORDER BY total_on_hand DESC")
        return [{"subsidiary": r["subsidiary"], "total_on_hand": float(r["total_on_hand"] or 0)} for r in rows]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/dashboard-stats")
def get_dashboard_stats(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        _require_permission(authorization, "dashboard", "view")
        tv   = run_query("SELECT SUM(CAST(REGEXP_REPLACE(total_cost,'[^0-9.]','','g') AS NUMERIC)) AS total FROM inventory_data")[0]["total"]
        tu   = run_query("SELECT SUM(CAST(REGEXP_REPLACE(sum_on_hand,'[^0-9.]','','g') AS NUMERIC)) AS total FROM inventory_data")[0]["total"]
        loc  = run_query("SELECT COUNT(DISTINCT location) AS count FROM inventory_data")[0]["count"]
        ls   = run_query("SELECT COUNT(*) AS count FROM inventory_data WHERE CAST(REGEXP_REPLACE(sum_on_hand,'[^0-9.]','','g') AS NUMERIC) < 10")[0]["count"]
        tvi  = run_query("SELECT item, display_name, inventory_number, location, CAST(REGEXP_REPLACE(total_cost,'[^0-9.]','','g') AS NUMERIC) AS val FROM inventory_data ORDER BY val DESC NULLS LAST LIMIT 5")
        tqi  = run_query("SELECT item, display_name, primary_units_type, agency_brand, CAST(REGEXP_REPLACE(sum_on_hand,'[^0-9.]','','g') AS NUMERIC) AS qty FROM inventory_data ORDER BY qty DESC NULLS LAST LIMIT 5")
        return {"totalValue": float(tv or 0), "totalUnits": float(tu or 0), "activeLocations": int(loc or 0), "lowStockAlerts": int(ls or 0), "topValueItems": tvi, "topQuantities": tqi}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/dashboard/filter-options")
def get_filter_options(authorization: Optional[str] = Header(default=None)) -> dict[str, list[str]]:
    try:
        _require_permission(authorization, "dashboard", "view")
        cats   = run_query("SELECT DISTINCT product_category AS val FROM inventory_data WHERE product_category IS NOT NULL AND product_category <> '' ORDER BY val ASC")
        brands = run_query("SELECT DISTINCT agency_brand AS val FROM inventory_data WHERE agency_brand IS NOT NULL AND agency_brand <> '' ORDER BY val ASC")
        subs   = run_query("SELECT DISTINCT subsidiary AS val FROM inventory_data WHERE subsidiary IS NOT NULL AND subsidiary <> '' ORDER BY val ASC")
        return {"categories": [r["val"] for r in cats], "brands": [r["val"] for r in brands], "subsidiaries": [r["val"] for r in subs]}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/dashboard/breakdown")
def get_breakdown(categories: Optional[str] = None, brands: Optional[str] = None, subsidiaries: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    n = "CAST(REGEXP_REPLACE(COALESCE(total_cost::text,'0'),'[^0-9.]','','g') AS NUMERIC)"
    u = "CAST(REGEXP_REPLACE(COALESCE(sum_on_hand::text,'0'),'[^0-9.]','','g') AS NUMERIC)"
    conds: list[str] = []
    params: list[Any] = []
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
    try:
        _require_permission(authorization, "dashboard", "view")
        bc  = run_query(f"SELECT product_category AS label, SUM({n}) AS total_value, SUM({u}) AS total_units FROM inventory_data {where} GROUP BY product_category ORDER BY total_value DESC NULLS LAST LIMIT 15", params)
        bb  = run_query(f"SELECT agency_brand AS label, SUM({n}) AS total_value, SUM({u}) AS total_units FROM inventory_data {where} GROUP BY agency_brand ORDER BY total_value DESC NULLS LAST LIMIT 15", params)
        bs  = run_query(f"SELECT subsidiary AS label, SUM({n}) AS total_value, SUM({u}) AS total_units FROM inventory_data {where} GROUP BY subsidiary ORDER BY total_value DESC NULLS LAST", params)
        tot = run_query(f"SELECT SUM({n}) AS total_value, SUM({u}) AS total_units, COUNT(*) AS total_items FROM inventory_data {where}", params)[0]
        def fmt(rows): return [{"label": r.get("label") or "Unknown", "total_value": float(r.get("total_value") or 0), "total_units": float(r.get("total_units") or 0)} for r in rows]
        return {"byCategory": fmt(bc), "byBrand": fmt(bb), "bySubsidiary": fmt(bs), "totalValue": float(tot.get("total_value") or 0), "totalUnits": float(tot.get("total_units") or 0), "totalItems": int(tot.get("total_items") or 0)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# ── Sales endpoints ───────────────────────────────────────────────────────────

_SA = "COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(amount,'0'),'[^0-9.]','','g'),''),'0')::NUMERIC"
_SQ = "COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(qty,'0'),'[^0-9.]','','g'),''),'0')::NUMERIC"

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
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/kpis")
def sales_kpis(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        row = run_query(f"SELECT SUM({_SA}) AS total_amount, SUM({_SQ}) AS total_qty, COUNT(*) AS total_transactions, COUNT(DISTINCT document_no) AS unique_docs FROM sales_data {where}", vals)[0]
        return {"totalAmount": float(row.get("total_amount") or 0), "totalQty": float(row.get("total_qty") or 0), "totalTransactions": int(row.get("total_transactions") or 0), "uniqueDocs": int(row.get("unique_docs") or 0)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/monthly-trend")
def sales_monthly_trend(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        rows = run_query(f"SELECT sales_month AS month, SUM({_SA}) AS amount, COUNT(*) AS transactions FROM sales_data {where} GROUP BY sales_month ORDER BY MIN(TO_DATE('01-' || sales_month, 'DD-Mon-YY')) ASC", vals)
        return [{"month": r["month"], "amount": float(r["amount"] or 0), "transactions": int(r["transactions"] or 0)} for r in rows]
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
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/sales/top-items")
def sales_top_items(year: Optional[str] = None, month: Optional[str] = None, division: Optional[str] = None, salesperson: Optional[str] = None, brand: Optional[str] = None, search: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> list[dict[str, Any]]:
    try:
        _require_permission(authorization, "sales", "view")
        where, vals = _sw({"year": year, "month": month, "division": division, "salesperson": salesperson, "brand": brand, "search": search})
        rows = run_query(f"SELECT item, item_memo, SUM({_SA}) AS amount, SUM({_SQ}) AS qty FROM sales_data {where} GROUP BY item, item_memo ORDER BY amount DESC LIMIT 10", vals)
        return [{"item": r.get("item") or r.get("item_memo") or "Unknown", "label": (r.get("item_memo") or r.get("item") or "Unknown")[:40], "amount": float(r.get("amount") or 0), "qty": float(r.get("qty") or 0)} for r in rows]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=int(os.getenv("PORT", "8000")), reload=True)
