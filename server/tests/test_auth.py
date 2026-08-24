"""
Auth tests: password hashing (including the legacy-plaintext upgrade path), login,
and confirmation that the plaintext password-reveal endpoint is gone for good.
"""
from tests.conftest import auth_headers, create_user, login


def test_login_success_returns_token(client, db_module):
    create_user(db_module, email="alice@example.com", password="Correct123", role="admin")
    response = client.post("/api/login", json={"email": "alice@example.com", "password": "Correct123"})
    assert response.status_code == 200
    body = response.json()
    assert body["access_token"]
    assert body["user"]["email"] == "alice@example.com"


def test_login_wrong_password_rejected(client, db_module):
    create_user(db_module, email="bob@example.com", password="Correct123")
    response = client.post("/api/login", json={"email": "bob@example.com", "password": "WrongPassword1"})
    assert response.status_code == 401


def test_login_unknown_email_rejected(client):
    response = client.post("/api/login", json={"email": "nobody@example.com", "password": "Whatever123"})
    assert response.status_code == 401


def test_legacy_plaintext_password_is_upgraded_to_bcrypt_on_login(client, db_module):
    # Simulate a row left over from before password hashing existed.
    user_id = create_user(db_module, email="legacy@example.com", password_hash="PlainTextPassword1")

    before = db_module.run_query("SELECT password_hash FROM users WHERE id = %s", [user_id])[0]["password_hash"]
    assert before == "PlainTextPassword1"

    response = client.post("/api/login", json={"email": "legacy@example.com", "password": "PlainTextPassword1"})
    assert response.status_code == 200

    after = db_module.run_query("SELECT password_hash FROM users WHERE id = %s", [user_id])[0]["password_hash"]
    assert after != "PlainTextPassword1"
    assert after.startswith(("$2a$", "$2b$", "$2y$"))

    # And logging in again now goes through the bcrypt path successfully.
    response = client.post("/api/login", json={"email": "legacy@example.com", "password": "PlainTextPassword1"})
    assert response.status_code == 200


def test_password_reveal_endpoint_no_longer_exists(client, db_module):
    user_id = create_user(db_module, email="admin@example.com", role="admin", password="Correct123")
    token = login(client, "admin@example.com", "Correct123")
    response = client.get(f"/api/users/{user_id}/password", headers=auth_headers(token))
    assert response.status_code == 404


def test_me_requires_authorization(client):
    response = client.get("/api/me")
    assert response.status_code == 401


def test_register_endpoint_disabled(client):
    response = client.post("/api/register", json={"name": "x", "email": "x@example.com", "password": "12345678"})
    assert response.status_code == 403
