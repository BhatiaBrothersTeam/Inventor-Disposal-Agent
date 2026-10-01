"""
Auth tests: password hashing (including the legacy-plaintext upgrade path), login,
and confirmation that the plaintext password-reveal endpoint is gone for good.
"""
from main import UserCreateRequest
from tests.conftest import auth_headers, create_user, login


def test_login_sets_secure_cookie(client, db_module):
    create_user(db_module, email="alice@example.com", password="Correct123", role="admin")
    response = client.post("/api/login", json={"email": "alice@example.com", "password": "Correct123"})
    assert response.status_code == 200
    body = response.json()
    assert "access_token" not in body
    cookie = response.headers["set-cookie"]
    assert "inventory_session=" in cookie
    assert "httponly" in cookie.lower()
    assert "secure" in cookie.lower()
    assert "samesite=strict" in cookie.lower()
    assert body["user"]["email"] == "alice@example.com"


def test_cookie_auth_and_logout(client, db_module):
    create_user(db_module, email="cookie@example.com", password="Correct123")
    token = login(client, "cookie@example.com", "Correct123")
    client.cookies.set("inventory_session", token)
    assert client.get("/api/me").status_code == 200
    response = client.post("/api/logout")
    assert "Max-Age=0" in response.headers["set-cookie"]


def test_invalid_cookie_returns_401(client):
    client.cookies.set("inventory_session", "not-a-valid-token")
    assert client.get("/api/me").status_code == 401


def test_login_wrong_password_rejected(client, db_module):
    create_user(db_module, email="bob@example.com", password="Correct123")
    response = client.post("/api/login", json={"email": "bob@example.com", "password": "WrongPassword1"})
    assert response.status_code == 401


def test_login_unknown_email_rejected(client):
    response = client.post("/api/login", json={"email": "nobody@example.com", "password": "Whatever123"})
    assert response.status_code == 401


def test_login_short_or_malformed_input_returns_uniform_401(client):
    # Regression: LoginRequest used to reuse the account-creation password/email
    # validators, so a short password guess or a malformed email 422'd instead of
    # 401'ing - leaking password-policy details, and skipping the rate limiter entirely
    # since Pydantic validation runs before the route body (and its rate-limit check).
    short_password = client.post("/api/login", json={"email": "someone@example.com", "password": "short"})
    assert short_password.status_code == 401

    bad_email = client.post("/api/login", json={"email": "not-an-email", "password": "Whatever123"})
    assert bad_email.status_code == 401


def test_user_role_validation_is_case_insensitive():
    for role in ["admin", "Admin", "manager", "Manager", "operator", "Operator", "viewer", "Viewer"]:
        user = UserCreateRequest(
            name="Test User",
            phone="1234567890",
            email="rolecheck@example.com",
            designation="Tester",
            company_name="Example Inc",
            password="Correct123",
            role=role,
        )
        assert user.role.lower() in {"admin", "manager", "operator", "viewer"}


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
    # GET /api/users/{id}/password (the old plaintext-reveal endpoint) is gone. The same
    # path now only serves PUT (password reset, tested separately), so a GET here is
    # correctly rejected as 405 Method Not Allowed rather than a 404 - either way, no
    # response body ever contains a password.
    user_id = create_user(db_module, email="admin@example.com", role="admin", password="Correct123")
    token = login(client, "admin@example.com", "Correct123")
    response = client.get(f"/api/users/{user_id}/password", headers=auth_headers(token))
    assert response.status_code == 405
    assert "password" not in (response.json() or {})


def test_password_reset_endpoint_changes_password_only(client, db_module):
    user_id = create_user(db_module, email="carol@example.com", role="admin", password="Correct123")
    token_before_reset = login(client, "carol@example.com", "Correct123")

    response = client.put(
        f"/api/users/{user_id}/password",
        json={"password": "BrandNewPass1"},
        headers=auth_headers(token_before_reset),
    )
    assert response.status_code == 200
    assert "password" not in response.json()

    # New password works; old one no longer does.
    new_token = login(client, "carol@example.com", "BrandNewPass1")
    stale = client.post("/api/login", json={"email": "carol@example.com", "password": "Correct123"})
    assert stale.status_code == 401

    # Version-based JWT revocation: the token issued BEFORE the reset must now be
    # rejected outright (not just the password), even though it hasn't expired yet.
    assert client.get("/api/me", headers=auth_headers(token_before_reset)).status_code == 401
    # A token issued AFTER the reset carries the new token_version and still works.
    assert client.get("/api/me", headers=auth_headers(new_token)).status_code == 200


def test_password_reset_ignores_incomplete_profile_fields(client, db_module):
    # Regression test: resetting a password must not run the full profile validators
    # (phone/designation/etc.) that a legacy row with incomplete data would fail.
    user_id = create_user(db_module, email="dave@example.com", role="admin", password="Correct123")
    db_module.run_query("UPDATE users SET phone = NULL, designation = '' WHERE id = %s", [user_id], fetch=False)
    token = login(client, "dave@example.com", "Correct123")

    response = client.put(
        f"/api/users/{user_id}/password",
        json={"password": "BrandNewPass1"},
        headers=auth_headers(token),
    )
    assert response.status_code == 200


def test_login_rate_limit_trips_and_resets(client, db_module):
    create_user(db_module, email="erin@example.com", password="Correct123")

    for _ in range(5):
        response = client.post("/api/login", json={"email": "erin@example.com", "password": "WrongPassword1"})
        assert response.status_code == 401

    # The 6th rapid attempt for the same email (from the same client IP) is throttled,
    # even with the correct password this time.
    sixth = client.post("/api/login", json={"email": "erin@example.com", "password": "Correct123"})
    assert sixth.status_code == 429

    # A different email from the same client is unaffected — the limit is per email+IP.
    create_user(db_module, email="frank@example.com", password="Correct123")
    other = client.post("/api/login", json={"email": "frank@example.com", "password": "Correct123"})
    assert other.status_code == 200


def test_me_requires_authorization(client):
    response = client.get("/api/me")
    assert response.status_code == 401


def test_register_endpoint_disabled(client):
    response = client.post("/api/register", json={"name": "x", "email": "x@example.com", "password": "12345678"})
    assert response.status_code == 403
