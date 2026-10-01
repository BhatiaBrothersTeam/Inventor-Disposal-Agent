"""
Shared pytest fixtures for the backend test suite.

Every test runs against a disposable Postgres database created just for the test
session (never the live application database, which holds real business data) —
see `test_database` below. The database is dropped again at the end of the run.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

import bcrypt
import psycopg2
import pytest
from dotenv import load_dotenv

SERVER_DIR = Path(__file__).resolve().parent.parent
load_dotenv(SERVER_DIR / ".env")
sys.path.insert(0, str(SERVER_DIR))

TEST_DB_NAME = f"inventory_test_{os.getpid()}"


def _admin_connection(dbname: str = "postgres"):
    return psycopg2.connect(
        user=os.getenv("DB_USER"),
        host=os.getenv("DB_HOST"),
        password=os.getenv("DB_PASSWORD"),
        port=os.getenv("DB_PORT", "5432"),
        dbname=dbname,
    )


@pytest.fixture(scope="session", autouse=True)
def test_database():
    """Create an isolated database for this test run and point DB_NAME at it before
    any application module is imported, so db.py's connection pool only ever talks
    to the disposable test database."""
    conn = _admin_connection()
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute(f'DROP DATABASE IF EXISTS "{TEST_DB_NAME}"')
        cur.execute(f'CREATE DATABASE "{TEST_DB_NAME}"')
    conn.close()

    os.environ["DB_NAME"] = TEST_DB_NAME

    yield TEST_DB_NAME

    try:
        import db as db_module

        db_module.close_db()
    except ImportError:
        pass

    conn = _admin_connection()
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute(f'DROP DATABASE IF EXISTS "{TEST_DB_NAME}"')
    conn.close()


@pytest.fixture()
def client(test_database):
    """A FastAPI TestClient whose lifespan (startup_event) runs migrations against
    the disposable test database before the first request."""
    from fastapi.testclient import TestClient

    import main

    with TestClient(main.app) as test_client:
        yield test_client


@pytest.fixture()
def db_module(client):
    import db

    return db


def create_user(
    db,
    *,
    email: str,
    password: str = "TestPass123",
    role: str = "operator",
    divisions: list[str] | None = None,
    permissions: dict[str, list[str]] | None = None,
    password_hash: str | None = None,
) -> int:
    """Insert a test user directly (bypassing the API) with full control over role,
    divisions, and per-module permissions. Returns the new user id."""
    stored_hash = password_hash or bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
    rows = db.run_query(
        """
        INSERT INTO users (name, phone, email, designation, role, password_hash, divisions, is_active)
        VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, TRUE)
        RETURNING id
        """,
        ["Test User", "0000000000", email, "Tester", role, stored_hash, json.dumps(divisions or [])],
    )
    user_id = rows[0]["id"]

    for module_name, actions in (permissions or {}).items():
        db.run_query(
            """
            INSERT INTO user_permissions (user_id, module_name, can_view, can_add, can_edit, can_delete, can_export, can_approve)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """,
            [
                user_id,
                module_name,
                "view" in actions,
                "add" in actions,
                "edit" in actions,
                "delete" in actions,
                "export" in actions,
                "approve" in actions,
            ],
            fetch=False,
        )
    return user_id


def login(client, email: str, password: str = "TestPass123") -> str:
    response = client.post("/api/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    return response.cookies["inventory_session"]


def auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def seed_inventory_row(db, **overrides: Any) -> None:
    row = {
        "location": "Test Warehouse",
        "agency_brand": "TestBrand",
        "item": "TEST-ITEM-1",
        "display_name": "Test Item",
        "primary_units_type": "Each",
        "primary_stock_unit": "Each",
        "status": "Active",
        "sum_on_hand": "10",
        "avg_cost": "5.00",
        "total_cost": "50.00",
        "subsidiary": "Test Subsidiary",
        "product_category": "Test Category",
        "product_segment": "Test Segment",
        "inventory_number": "INV-TEST-1",
        **overrides,
    }
    db.run_query(
        """
        INSERT INTO inventory_data
            (location, agency_brand, item, display_name, primary_units_type, primary_stock_unit,
             status, sum_on_hand, avg_cost, total_cost, subsidiary, product_category, product_segment, inventory_number)
        VALUES (%(location)s, %(agency_brand)s, %(item)s, %(display_name)s, %(primary_units_type)s,
                %(primary_stock_unit)s, %(status)s, %(sum_on_hand)s, %(avg_cost)s, %(total_cost)s,
                %(subsidiary)s, %(product_category)s, %(product_segment)s, %(inventory_number)s)
        """,
        row,
        fetch=False,
    )
