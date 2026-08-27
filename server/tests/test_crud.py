"""
CRUD flow tests: the new /api/leads endpoint (backing the previously-dead "Add Lead"
form) and inventory add/delete.
"""
from tests.conftest import auth_headers, create_user, login


def test_create_lead_success(client, db_module):
    create_user(db_module, email="leadadmin@example.com", role="admin")
    token = login(client, "leadadmin@example.com")

    response = client.post(
        "/api/leads",
        json={"lead_id": "LEAD-001", "source": "Website", "amount": "5000", "status": "New"},
        headers=auth_headers(token),
    )
    assert response.status_code == 200
    lead = response.json()["lead"]
    assert lead["lead_id"] == "LEAD-001"
    assert lead["status"] == "New"
    assert lead["created_by"] is not None


def test_create_lead_duplicate_id_conflicts(client, db_module):
    create_user(db_module, email="leadadmin2@example.com", role="admin")
    token = login(client, "leadadmin2@example.com")

    payload = {"lead_id": "LEAD-DUP", "source": "Referral", "amount": "1000", "status": "New"}
    first = client.post("/api/leads", json=payload, headers=auth_headers(token))
    assert first.status_code == 200

    second = client.post("/api/leads", json=payload, headers=auth_headers(token))
    assert second.status_code == 409


def test_create_lead_rejects_invalid_status(client, db_module):
    create_user(db_module, email="leadadmin3@example.com", role="admin")
    token = login(client, "leadadmin3@example.com")

    response = client.post(
        "/api/leads",
        json={"lead_id": "LEAD-002", "source": "Website", "amount": "1000", "status": "NotARealStatus"},
        headers=auth_headers(token),
    )
    assert response.status_code == 422


def test_create_lead_requires_permission(client, db_module):
    create_user(db_module, email="noleadperm@example.com", permissions={})
    token = login(client, "noleadperm@example.com")

    response = client.post(
        "/api/leads",
        json={"lead_id": "LEAD-003", "source": "Website", "amount": "1000", "status": "New"},
        headers=auth_headers(token),
    )
    assert response.status_code == 403


def test_add_and_delete_inventory_item(client, db_module):
    create_user(db_module, email="invadmin@example.com", role="admin")
    token = login(client, "invadmin@example.com")

    created = client.post(
        "/api/inventory",
        json={
            "location": "WH1",
            "agency_brand": "Acme",
            "item": "CRUD-TEST-1",
            "display_name": "Crud Test Widget",
            "status": "Active",
            "sum_on_hand": "5",
            "avg_cost": "10",
            "total_cost": "50",
            "subsidiary": "Test Sub",
        },
        headers=auth_headers(token),
    )
    assert created.status_code == 200
    assert created.json()["item"] == "CRUD-TEST-1"

    listing = client.get("/api/inventory?search=CRUD-TEST-1", headers=auth_headers(token))
    assert listing.json()["total"] == 1

    deleted = client.delete("/api/inventory/CRUD-TEST-1", headers=auth_headers(token))
    assert deleted.status_code == 200

    listing_after = client.get("/api/inventory?search=CRUD-TEST-1", headers=auth_headers(token))
    assert listing_after.json()["total"] == 0
