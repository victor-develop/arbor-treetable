"""Suggestions and comments made with a column's FIELD key show up everywhere.

updateCell / addComment accept a column by id or field key. Records filed by
field key used to be stored that way, and the readers (review inbox, the
snapshot's pending and comment marks, the comment thread) match on the id, so
they silently vanished. New writes are stored by id; rows already stored by
field key are still found.
"""

from __future__ import annotations

import importlib

import pytest
from fastapi.testclient import TestClient

USER = "owner@example.com"
MAYA = "maya@example.com"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'refs.db'}")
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


def _act(c, action_id, params):
    resp = c.post("/api/method/arbor.execute_action", json={"action_id": action_id, "params": params})
    assert resp.status_code == 200, resp.text
    return resp.json()["message"]


def _sheet_with_maya_column(c):
    resp = c.post("/api/method/arbor.create_sheet", json={"name": "s1", "title": "S"})
    assert resp.status_code == 200, resp.text
    _act(c, "addColumn", {"sheet": "s1", "field": "due", "label": "Due", "type": "text"})
    node = _act(c, "addNode", {"sheet": "s1", "parent": None})["data"]["node"]
    _act(c, "grantColumn", {"sheet": "s1", "column": "due", "column_owner": MAYA})
    snap = c.get("/api/method/arbor.get_sheet_snapshot", params={"sheet": "s1"}).json()["message"]
    col_id = next(col["name"] for col in snap["columns"] if col["field"] == "due")
    return node, col_id


def _snapshot_node(c, node):
    snap = c.get("/api/method/arbor.get_sheet_snapshot", params={"sheet": "s1"}).json()["message"]
    return next(n for n in snap["nodes"] if n["name"] == node), snap


def test_field_key_suggestion_reaches_inbox_and_pending_mark(client):
    c, _ = client
    node, col_id = _sheet_with_maya_column(c)
    out = _act(c, "updateCell", {"sheet": "s1", "node": node, "column": "due", "value": "2027-02-08"})
    assert out["kind"] == "suggested"

    crs = c.get("/api/method/arbor.list_change_requests", params={"sheet": "s1"}).json()["message"]
    assert [cr["name"] for cr in crs] == [out["change_request"]]
    assert crs[0]["payload"]["column"] == col_id

    n, _ = _snapshot_node(c, node)
    assert [p["change_request"] for p in n["pending"][col_id]] == [out["change_request"]]


def test_field_key_comment_is_listed_and_counted(client):
    c, _ = client
    node, col_id = _sheet_with_maya_column(c)
    _act(c, "addComment", {"sheet": "s1", "node": node, "column": "due", "body": "booked"})

    thread = c.get(
        "/api/method/arbor.list_cell_comments", params={"sheet": "s1", "node": node, "column": col_id}
    ).json()["message"]
    assert [t["body"] for t in thread] == ["booked"]
    n, _ = _snapshot_node(c, node)
    assert n["comments"][col_id]["open"] == 1


def test_rows_already_stored_by_field_key_are_found(client):
    c, app_module = client
    node, col_id = _sheet_with_maya_column(c)
    from arbor.standalone import models as m

    session = app_module.SessionLocal()
    try:
        session.add(
            m.ChangeRequest(
                name="legacy-cr",
                sheet="s1",
                target_kind="cell-value",
                operation="update",
                status="proposed",
                requester=USER,
                payload={"sheet": "s1", "node": node, "column": "due", "value": "x"},
                changes=[],
            )
        )
        session.add(
            m.CellComment(
                name="legacy-comment", sheet="s1", node=node, column="due", author=USER, body="old"
            )
        )
        session.commit()
    finally:
        session.close()

    crs = c.get("/api/method/arbor.list_change_requests", params={"sheet": "s1"}).json()["message"]
    assert "legacy-cr" in [cr["name"] for cr in crs]
    n, _ = _snapshot_node(c, node)
    assert "legacy-cr" in [p["change_request"] for p in n["pending"][col_id]]
    thread = c.get(
        "/api/method/arbor.list_cell_comments", params={"sheet": "s1", "node": node, "column": col_id}
    ).json()["message"]
    assert [t["body"] for t in thread] == ["old"]
    assert n["comments"][col_id]["open"] == 1
