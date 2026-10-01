"""Health-check endpoint: GET /health, no auth required."""


def test_health_check_reports_ok_when_db_is_up(client):
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["db"] == "connected"


def test_health_check_requires_no_authorization(client):
    # No Authorization header at all — this must not 401 like every other route.
    response = client.get("/health")
    assert response.status_code != 401


def test_api_health_and_ready(client, monkeypatch):
    import main

    assert client.get("/api/health").status_code == 200
    assert client.get("/api/ready").status_code == 200

    def unavailable(*args, **kwargs):
        raise main.DatabaseUnavailableError("Database unavailable")

    monkeypatch.setattr(main, "run_query", unavailable)
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/ready").status_code == 503
