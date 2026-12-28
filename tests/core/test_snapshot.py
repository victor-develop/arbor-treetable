"""Snapshot serializer shape (ARCHITECTURE §4.3) — the one shape web/api/agent
consume."""

from __future__ import annotations

from arbor.core.executor import execute_action
from arbor.core.snapshot import serialize_snapshot
from arbor.core.testing import InMemoryRepository, RecordingEventSink
from arbor.core.types import Actor, ActorType
from tests.fixtures.canonical import B, seed_canonical_sheet


def _hints(fx):
    return {
        "actor": B,
        "can_edit_column": {fx.col_name: True, fx.col_notes: True, fx.col_status: False},
        "can_change_structure": {fx.X: False, fx.Y: False},
    }


def test_snapshot_top_level_shape():
    fx = seed_canonical_sheet()
    snap = serialize_snapshot(
        fx.repo.get_sheet(fx.sheet),
        fx.repo.list_columns(fx.sheet),
        fx.repo.list_nodes(fx.sheet),
        fx.repo.values,
        _hints(fx),
    )
    assert set(snap.keys()) == {"sheet", "columns", "nodes", "label_column", "actor", "viewer"}
    assert snap["sheet"]["name"] == fx.sheet
    assert snap["actor"] == B
    assert snap["label_column"] == fx.col_name


def test_snapshot_nodes_ordered_by_lft_with_labels_and_values():
    fx = seed_canonical_sheet()
    snap = serialize_snapshot(
        fx.repo.get_sheet(fx.sheet),
        fx.repo.list_columns(fx.sheet),
        fx.repo.list_nodes(fx.sheet),
        fx.repo.values,
        _hints(fx),
    )
    names = [n["name"] for n in snap["nodes"]]
    assert names[0] == fx.R  # root first (preorder)
    x = next(n for n in snap["nodes"] if n["name"] == fx.X)
    assert x["label"] == "Task X"
    assert x["values"][fx.col_budget] == 1000


def test_snapshot_emits_per_cell_pending_marks_sparsely():
    """``pending`` (keyed by (node, column)) surfaces open suggestions per cell.
    Sparse: a cell with no mark is simply absent from the node's pending map, so
    the FE lights the marker only where a Change Request actually targets."""
    fx = seed_canonical_sheet()
    mark = {"change_request": "CR-1", "requester": "dev@a.example", "value": "proposed"}
    snap = serialize_snapshot(
        fx.repo.get_sheet(fx.sheet),
        fx.repo.list_columns(fx.sheet),
        fx.repo.list_nodes(fx.sheet),
        fx.repo.values,
        _hints(fx),
        pending={(fx.X, fx.col_status): [mark]},
    )
    x = next(n for n in snap["nodes"] if n["name"] == fx.X)
    y = next(n for n in snap["nodes"] if n["name"] == fx.Y)
    assert x["pending"] == {fx.col_status: [mark]}  # only the targeted cell
    assert fx.col_budget not in x["pending"]  # untargeted cell absent (sparse)
    assert y["pending"] == {}  # untouched node → empty


def test_snapshot_pending_defaults_empty_when_omitted():
    fx = seed_canonical_sheet()
    snap = serialize_snapshot(
        fx.repo.get_sheet(fx.sheet),
        fx.repo.list_columns(fx.sheet),
        fx.repo.list_nodes(fx.sheet),
        fx.repo.values,
        _hints(fx),
    )
    assert all(n["pending"] == {} for n in snap["nodes"])


def test_snapshot_carries_acl_affordances():
    fx = seed_canonical_sheet()
    snap = serialize_snapshot(
        fx.repo.get_sheet(fx.sheet),
        fx.repo.list_columns(fx.sheet),
        fx.repo.list_nodes(fx.sheet),
        fx.repo.values,
        _hints(fx),
    )
    cols = {c["name"]: c for c in snap["columns"]}
    assert cols[fx.col_name]["can_edit"] is True
    assert cols[fx.col_status]["can_edit"] is False
    assert cols[fx.col_status]["editors"] == [B]


def _created_sheet_snapshot(params):
    repo, sink = InMemoryRepository(), RecordingEventSink()
    actor = Actor("maker@a.example", ActorType.HUMAN)
    sheet = execute_action("createSheet", params, actor, repo, sink).data["sheet"]
    return sheet, serialize_snapshot(
        repo.get_sheet(sheet),
        repo.list_columns(sheet),
        repo.list_nodes(sheet),
        {},
        {"actor": actor.user},
    )


def test_snapshot_sheet_block_carries_title():
    """The header shows the sheet's title, so the snapshot carries it."""
    sheet, snap = _created_sheet_snapshot({"title": "Q1 Product Roadmap", "name": "roadmap"})
    assert snap["sheet"]["name"] == "roadmap"
    assert snap["sheet"]["title"] == "Q1 Product Roadmap"


def test_snapshot_title_for_sheet_created_without_a_name():
    """No name → an autonamed id; the title still comes through unchanged."""
    sheet, snap = _created_sheet_snapshot({"title": "Launch plan"})
    assert snap["sheet"]["name"] == sheet
    assert snap["sheet"]["title"] == "Launch plan"


def test_snapshot_title_is_empty_string_when_the_view_has_none():
    """A sheet view without a title serializes "" (never None, never the name),
    so the FE can tell an untitled sheet apart."""
    fx = seed_canonical_sheet()
    sv = fx.repo.get_sheet(fx.sheet)
    if hasattr(sv, "title"):
        sv.title = ""
    snap = serialize_snapshot(
        sv,
        fx.repo.list_columns(fx.sheet),
        fx.repo.list_nodes(fx.sheet),
        fx.repo.values,
        _hints(fx),
    )
    assert snap["sheet"]["title"] == ""
