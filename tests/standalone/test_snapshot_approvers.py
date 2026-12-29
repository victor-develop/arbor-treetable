"""Each snapshot column lists everyone who may approve a suggestion on it
(the owner plus every editor), so the grid's "who approves" hint is not a
guess from column_owner alone."""

from __future__ import annotations

import importlib

import pytest
from fastapi.testclient import TestClient

USER = "owner@example.com"
MAYA = "maya@example.com"
EDITOR = "editor@example.com"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'approvers.db'}")
    monkeypatch.setenv("ARBOR_DEV_LOGIN", "1")
    monkeypatch.setenv("ARBOR_NO_BACKGROUND", "1")
    monkeypatch.delenv("ARBOR_OIDC_ISSUER", raising=False)
    monkeypatch.delenv("ARBOR_OIDC_CLIENT_ID", raising=False)

    from arbor.standalone import app as app_module

    app_module = importlib.reload(app_module)
    with TestClient(app_module.app) as c:
        assert c.post("/api/method/login", json={"usr": USER, "pwd": "x"}).status_code == 200
        yield c


def _act(c, action_id, params):
    resp = c.post("/api/method/arbor.execute_action", json={"action_id": action_id, "params": params})
    assert resp.status_code == 200, resp.text
    return resp.json()["message"]


def _columns(c):
    snap = c.get("/api/method/arbor.get_sheet_snapshot", params={"sheet": "s1"}).json()["message"]
    return {col["field"]: col for col in snap["columns"]}


def test_column_approvers_are_owner_plus_editors(client):
    c = client
    assert c.post("/api/method/arbor.create_sheet", json={"name": "s1", "title": "S"}).status_code == 200
    _act(c, "addColumn", {"sheet": "s1", "field": "due", "label": "Due", "type": "text"})
    _act(c, "grantColumn", {"sheet": "s1", "column": "due", "column_owner": MAYA, "editors": [EDITOR]})

    cols = _columns(c)
    assert cols["due"]["approvers"] == sorted([MAYA, EDITOR])
    assert cols["due"]["can_edit"] is False
    assert USER in cols["title"]["approvers"]
