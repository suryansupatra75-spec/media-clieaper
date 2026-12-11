"""本地后端来源守卫：其他网页不能读 Key、不能发写请求，自家前端和 CLI 不受影响。"""
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient

from backend.core.local_origin_guard import LocalOriginGuard, allowed_origins


def make_client(enforce_local_host: bool, base_url: str = "http://127.0.0.1:8000") -> TestClient:
    app = FastAPI()
    origins = allowed_origins()
    app.add_middleware(LocalOriginGuard, origins=origins, enforce_local_host=enforce_local_host)
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=True,
                       allow_methods=["*"], allow_headers=["*"])

    @app.get("/settings")
    def read():
        return {"key": "sk-secret"}

    @app.post("/import")
    def write():
        return {"ok": True}

    return TestClient(app, base_url=base_url)


def test_foreign_page_cannot_read_response_via_cors():
    c = make_client(True)
    r = c.get("/settings", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers
    r = c.get("/settings", headers={"Origin": "tauri://localhost"})
    assert r.headers["access-control-allow-origin"] == "tauri://localhost"


def test_foreign_page_cannot_post_simple_request():
    c = make_client(True)
    r = c.post("/import", data={"url": "x"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert r.json()["error_code"] == "origin_not_allowed"
    r = c.post("/import", headers={"Origin": "null"})
    assert r.status_code == 403


def test_app_origins_and_non_browser_clients_allowed():
    c = make_client(True)
    for origin in ("tauri://localhost", "http://tauri.localhost", "http://localhost:3000"):
        assert c.post("/import", headers={"Origin": origin}).status_code == 200
    # CLI / curl / Tauri reqwest 不带 Origin
    assert c.post("/import").status_code == 200


def test_preflight_from_app_origin_succeeds():
    c = make_client(True)
    r = c.options("/import", headers={"Origin": "tauri://localhost", "Access-Control-Request-Method": "POST"})
    assert r.status_code == 200


def test_desktop_rejects_dns_rebinding_host():
    c = make_client(True, base_url="http://attacker.example:8000")
    assert c.get("/settings").status_code == 403
    assert make_client(True, base_url="http://localhost:51234").get("/settings").status_code == 200


def test_web_mode_same_origin_and_extra_origins(monkeypatch):
    # Docker 从局域网 IP 直接访问 :8000 → 同源放行
    c = make_client(False, base_url="http://192.168.1.20:8000")
    assert c.post("/import", headers={"Origin": "http://192.168.1.20:8000"}).status_code == 200
    # 前端在 :3000、后端在 :8000 的局域网部署 → 需要显式加入
    assert c.post("/import", headers={"Origin": "http://192.168.1.20:3000"}).status_code == 403
    monkeypatch.setenv("AUTOCLIP_ALLOWED_ORIGINS", "http://192.168.1.20:3000")
    c = make_client(False, base_url="http://192.168.1.20:8000")
    assert c.post("/import", headers={"Origin": "http://192.168.1.20:3000"}).status_code == 200


def test_debug_routes_not_mounted_by_default():
    from backend.api.v1 import api_router
    assert not any(getattr(r, "path", "").startswith("/debug") for r in api_router.routes)


def make_api_client(
    enforce_local_host: bool = False,
    mode: str | None = "web",
    access_token: str | None = None,
    base_url: str = "http://127.0.0.1:8000",
) -> TestClient:
    app = FastAPI()
    origins = allowed_origins(mode=mode)
    app.add_middleware(
        LocalOriginGuard,
        origins=origins,
        enforce_local_host=enforce_local_host,
        access_token=access_token,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/health")
    def root_health():
        return {"status": "ok"}

    @app.get("/api/health/")
    def api_health():
        return {"status": "healthy"}

    @app.get("/api/v1/health/")
    def v1_health():
        return {"status": "healthy"}

    @app.get("/api/v1/projects/")
    def list_projects():
        return {"projects": []}

    @app.post("/api/v1/projects/")
    def create_project():
        return {"id": "p1"}

    @app.get("/api/v1/files/clips/1/content")
    def stream_clip():
        return {"stream": True}

    @app.get("/")
    def index():
        return {"ui": True}

    return TestClient(app, base_url=base_url)


def test_capacitor_origins_allowed_in_web_mode_or_mobile_flag(monkeypatch):
    assert "https://localhost" not in allowed_origins(mode="desktop")
    assert "https://localhost" in allowed_origins(mode="web")

    monkeypatch.setenv("AUTOCLIP_MOBILE_ORIGINS", "true")
    assert set(["https://localhost", "http://localhost", "capacitor://localhost"]).issubset(
        set(allowed_origins(mode="desktop"))
    )

    c = make_api_client(enforce_local_host=False, mode="web")
    for origin in ("https://localhost", "http://localhost", "capacitor://localhost"):
        pre = c.options(
            "/api/v1/projects/",
            headers={"Origin": origin, "Access-Control-Request-Method": "POST"},
        )
        assert pre.status_code == 200
        assert pre.headers.get("access-control-allow-origin") == origin

        post = c.post("/api/v1/projects/", headers={"Origin": origin})
        assert post.status_code == 200
        assert post.headers.get("access-control-allow-origin") == origin


def test_access_token_protects_api_and_media_while_skipping_health_and_preflight(monkeypatch):
    monkeypatch.setenv("AUTOCLIP_ACCESS_TOKEN", "secret-mobile-token")
    c = make_api_client(enforce_local_host=False, mode="web")

    # Health endpoints and static UI root skip auth
    for path in ("/health", "/api/health/", "/api/v1/health/", "/"):
        assert c.get(path).status_code == 200, path

    # Preflight OPTIONS skips auth
    pre = c.options(
        "/api/v1/projects/",
        headers={
            "Origin": "https://localhost",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert pre.status_code == 200
    assert pre.headers.get("access-control-allow-origin") == "https://localhost"

    # Missing or wrong token returns 401 with CORS headers for allowed origin
    unauth = c.get("/api/v1/projects/", headers={"Origin": "https://localhost"})
    assert unauth.status_code == 401
    assert unauth.json()["error_code"] == "unauthorized"
    assert unauth.headers.get("www-authenticate") == "Bearer"
    assert unauth.headers.get("access-control-allow-origin") == "https://localhost"

    wrong = c.post(
        "/api/v1/projects/",
        headers={"Origin": "https://localhost", "Authorization": "Bearer wrong-token"},
    )
    assert wrong.status_code == 401

    # Valid Bearer header succeeds
    ok_bearer = c.get(
        "/api/v1/projects/",
        headers={"Origin": "https://localhost", "Authorization": "Bearer secret-mobile-token"},
    )
    assert ok_bearer.status_code == 200

    # Valid ?token= query param succeeds for media/download links
    ok_query = c.get("/api/v1/files/clips/1/content?token=secret-mobile-token")
    assert ok_query.status_code == 200

    # Wrong ?token= fails
    bad_query = c.get("/api/v1/files/clips/1/content?token=nope")
    assert bad_query.status_code == 401

    # Path normalization prevents //api bypass
    bypass = c.get("http://127.0.0.1:8000//api/v1/projects/")
    assert bypass.status_code == 401
