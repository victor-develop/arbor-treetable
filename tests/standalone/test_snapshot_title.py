"""The sheet header renders ``sheet.title`` from the snapshot, so the HTTP
snapshot of the standalone lane must carry it (it used to come only from
getSheetDefinition)."""

from __future__ import annotations

import importlib

import pytest
from fastapi.testclient import TestClient

USER = "maker@example.com"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'title.db'}")
    monkeypatch.setenv("ARBOR_DEV_LOGIN", "1")
    monkeypatch.setenv("ARBOR_NO_BACKGROUND", "1")
    monkeypatch.delenv("ARBOR_OIDC_ISSUER", raising=False)
    monkeypatch.delenv("ARBOR_OIDC_CLIENT_ID", raising=False)

    from arbor.standalone import app as app_module

    app_module = importlib.reload(app_module)
    with TestClient(app_module.app) as c:
        resp = c.post("/api/method/login", json={"usr": USER, "pwd": "ignored"})
        assert resp.status_code == 200, resp.text
        yield c, app_module


def _create(c, payload):
    resp = c.post("/api/method/arbor.create_sheet", json=payload)
    assert resp.status_code == 200, resp.text
    return resp.json()["message"]["sheet"]


def _snapshot(c, sheet):
    resp = c.get("/api/method/arbor.get_sheet_snapshot", params={"sheet": sheet})
    assert resp.status_code == 200, resp.text
    return resp.json()["message"]


def test_snapshot_carries_title_of_named_sheet(client):
    c, _ = client
    sheet = _create(c, {"name": "roadmap", "title": "Q1 Product Roadmap"})
    snap = _snapshot(c, sheet)
    assert snap["sheet"]["name"] == "roadmap"
    assert snap["sheet"]["title"] == "Q1 Product Roadmap"


def test_snapshot_carries_title_of_autonamed_sheet(client):
    c, _ = client
    sheet = _create(c, {"title": "Launch plan"})
    snap = _snapshot(c, sheet)
    assert snap["sheet"]["name"] == sheet != "Launch plan"
    assert snap["sheet"]["title"] == "Launch plan"


def test_snapshot_title_is_empty_for_untitled_row(client):
    c, app_module = client
    sheet = _create(c, {"title": "temp"})
    from arbor.standalone import models as m

    session = app_module.SessionLocal()
    try:
        session.get(m.Sheet, sheet).title = ""
        session.commit()
    finally:
        session.close()
    assert _snapshot(c, sheet)["sheet"]["title"] == ""
