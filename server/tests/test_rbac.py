"""
RBAC + division-scoping tests, run against a disposable database seeded with rows
across two different subsidiaries so cross-division leakage would be caught.
"""
from tests.conftest import auth_headers, create_user, login, seed_inventory_row


def test_missing_permission_returns_403(client, db_module):
    create_user(db_module, email="noperm@example.com", permissions={})
    token = login(client, "noperm@example.com")
    response = client.get("/api/inventory", headers=auth_headers(token))
    assert response.status_code == 403


def test_admin_bypasses_permission_matrix(client, db_module):
    create_user(db_module, email="admin2@example.com", role="admin", permissions={})
    token = login(client, "admin2@example.com")
    response = client.get("/api/inventory", headers=auth_headers(token))
    assert response.status_code == 200


def test_leads_view_is_not_granted_by_default(client, db_module):
    # Regression test: every user used to get "leads.view" for free regardless of
    # their assigned permissions. Confirms that override is gone.
    create_user(db_module, email="noleads@example.com", permissions={"inventory": ["view"]})
    token = login(client, "noleads@example.com")
    response = client.get("/api/leads", headers=auth_headers(token))
    assert response.status_code == 403


def test_leads_upload_requires_add_not_view(client, db_module):
    # Regression test: upload_leads used to accept EITHER leads.add OR leads.view.
    create_user(db_module, email="leadsviewonly@example.com", permissions={"leads": ["view"]})
    token = login(client, "leadsviewonly@example.com")
    response = client.post("/api/leads/upload", json={"records": []}, headers=auth_headers(token))
    assert response.status_code == 403


def test_division_restricted_user_only_sees_own_inventory(client, db_module):
    seed_inventory_row(db_module, item="A-1", inventory_number="A-1", subsidiary="Division A")
    seed_inventory_row(db_module, item="B-1", inventory_number="B-1", subsidiary="Division B")

    create_user(
        db_module,
        email="divuser@example.com",
        divisions=["Division A"],
        permissions={"inventory": ["view", "export"]},
    )
    token = login(client, "divuser@example.com")

    response = client.get("/api/inventory?limit=100", headers=auth_headers(token))
    assert response.status_code == 200
    items = response.json()["data"]
    assert len(items) == 1
    assert items[0]["subsidiary"] == "Division A"


def test_division_restricted_user_cannot_export_foreign_division(client, db_module):
    seed_inventory_row(db_module, item="A-2", inventory_number="A-2", subsidiary="Division A")
    seed_inventory_row(db_module, item="B-2", inventory_number="B-2", subsidiary="Division B")

    create_user(
        db_module,
        email="divuser2@example.com",
        divisions=["Division A"],
        permissions={"inventory": ["view", "export"]},
    )
    token = login(client, "divuser2@example.com")

    own = client.get("/api/inventory/export?subsidiary=Division%20A", headers=auth_headers(token))
    assert own.status_code == 200

    foreign = client.get("/api/inventory/export?subsidiary=Division%20B", headers=auth_headers(token))
    assert foreign.status_code == 403


def test_unrestricted_user_sees_all_divisions(client, db_module):
    seed_inventory_row(db_module, item="A-3", inventory_number="A-3", subsidiary="Division A")
    seed_inventory_row(db_module, item="B-3", inventory_number="B-3", subsidiary="Division B")

    # divisions=[] means unrestricted (see agent_hub.user_divisions).
    create_user(db_module, email="alldivs@example.com", divisions=[], permissions={"inventory": ["view"]})
    token = login(client, "alldivs@example.com")

    response = client.get("/api/inventory?limit=100", headers=auth_headers(token))
    subsidiaries = {row["subsidiary"] for row in response.json()["data"]}
    assert {"Division A", "Division B"}.issubset(subsidiaries)


def test_disposal_dashboard_uses_selected_division(client, db_module):
    seed_inventory_row(
        db_module,
        item="AGED-A",
        inventory_number="AGED-A",
        subsidiary="Dashboard Division A",
        total_cost="50.00",
    )
    seed_inventory_row(
        db_module,
        item="AGED-B",
        inventory_number="AGED-B",
        subsidiary="Dashboard Division B",
        total_cost="90.00",
    )
    create_user(
        db_module,
        email="assistant@example.com",
        divisions=["Dashboard Division A", "Dashboard Division B"],
        permissions={"ai_assistant": ["view"]},
    )
    token = login(client, "assistant@example.com")

    response = client.get(
        "/api/assistant/disposal-dashboard?division=Dashboard%20Division%20A",
        headers=auth_headers(token),
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["division"] == "Dashboard Division A"
    assert payload["kpis"]["aged_stock_value"] == 50.0
    assert {item["item"] for item in payload["top_items"]} == {"AGED-A"}
