"""
Tests for the batch endpoints that make agents.execution.run_execution_batch and
agents.strategy.run_weekly_strategy (previously fully implemented but unreachable —
no route or scheduler ever called either one) reachable on demand.

These only assert the permission/validation plumbing, not a successful run: both
underlying agent functions make real LLM calls, which shouldn't run in CI without a
provider key configured.
"""
from main import MAX_UPLOAD_ROWS
from tests.conftest import auth_headers, create_user, login


def test_execute_batch_requires_approve_permission(client, db_module):
    # "add" alone (not "approve") must not be enough — batch execution can trigger a
    # large number of live LLM calls and listing actions, so it's gated more strictly
    # than a single-SKU /api/execute call.
    create_user(db_module, email="batchexec_addonly@example.com", permissions={"execution_agent": ["add"]})
    token = login(client, "batchexec_addonly@example.com")

    response = client.post("/api/execute/batch", json={"skus": [{"sku": "X1"}]}, headers=auth_headers(token))
    assert response.status_code == 403


def test_execute_batch_rejects_empty_list(client, db_module):
    create_user(db_module, email="batchexec_admin@example.com", role="admin")
    token = login(client, "batchexec_admin@example.com")

    response = client.post("/api/execute/batch", json={"skus": []}, headers=auth_headers(token))
    assert response.status_code == 400


def test_execute_batch_rejects_oversized_list(client, db_module):
    create_user(db_module, email="batchexec_admin2@example.com", role="admin")
    token = login(client, "batchexec_admin2@example.com")

    skus = [{"sku": f"SKU-{i}", "listing_status": "Pending"} for i in range(MAX_UPLOAD_ROWS + 1)]
    response = client.post("/api/execute/batch", json={"skus": skus}, headers=auth_headers(token))
    assert response.status_code == 400


def test_weekly_strategy_refresh_requires_approve_permission(client, db_module):
    create_user(db_module, email="weekly_addonly@example.com", permissions={"strategy_agent": ["add"]})
    token = login(client, "weekly_addonly@example.com")

    response = client.post(
        "/api/strategy/weekly-refresh",
        json={"master_list": [{"sku": "X1"}]},
        headers=auth_headers(token),
    )
    assert response.status_code == 403


def test_weekly_strategy_refresh_rejects_empty_list(client, db_module):
    create_user(db_module, email="weekly_admin@example.com", role="admin")
    token = login(client, "weekly_admin@example.com")

    response = client.post("/api/strategy/weekly-refresh", json={"master_list": []}, headers=auth_headers(token))
    assert response.status_code == 400


def test_weekly_strategy_refresh_rejects_oversized_list(client, db_module):
    create_user(db_module, email="weekly_admin2@example.com", role="admin")
    token = login(client, "weekly_admin2@example.com")

    master_list = [{"sku": f"SKU-{i}"} for i in range(MAX_UPLOAD_ROWS + 1)]
    response = client.post(
        "/api/strategy/weekly-refresh",
        json={"master_list": master_list},
        headers=auth_headers(token),
    )
    assert response.status_code == 400


def test_classify_upload_rejects_oversized_file(client, db_module):
    create_user(db_module, email="upload_admin@example.com", role="admin")
    token = login(client, "upload_admin@example.com")

    records = [{"sku_code": f"SKU-{i}"} for i in range(MAX_UPLOAD_ROWS + 1)]
    response = client.post(
        "/api/classify/upload",
        json={"file_name": "too-big.csv", "records": records},
        headers=auth_headers(token),
    )
    assert response.status_code == 400
    assert str(MAX_UPLOAD_ROWS) in response.json()["detail"]
