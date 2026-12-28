"""moveNode / addNode ``after`` — the STORED sibling order.

Drag-to-reorder in the grid sends moveNode with an ``after`` anchor; the order
has to come back from the server (lft order and ``idx``), not just from the
client. Runs against the in-memory oracle AND (re-collected by
tests/standalone/sqlcore) against the SQL repository, whose sibling order was
previously insertion-only and silently ignored ``after``.
"""

from __future__ import annotations

from arbor.core.executor import execute_action
from arbor.core.testing import InMemoryRepository, RecordingEventSink
from arbor.core.types import Actor, ActorType

OWNER = "owner@example.com"


def _sheet(*roots: str, children: dict[str, list[str]] | None = None):
    repo = InMemoryRepository()
    repo.add_sheet("S", structural_owner=OWNER)
    for r in roots:
        repo.add_node(r, "S", None)
    for parent, kids in (children or {}).items():
        for k in kids:
            repo.add_node(k, "S", parent)
    return repo, RecordingEventSink(), Actor(OWNER, ActorType.HUMAN)


def _move(repo, sink, actor, node, new_parent, after):
    params = {"sheet": "S", "node": node, "new_parent": new_parent, "after": after}
    out = execute_action("moveNode", params, actor, repo, sink)
    assert out.kind == "executed"


def _children(repo, parent):
    nodes = [n for n in repo.list_nodes("S") if (n.parent or None) == parent]
    by_lft = [n.name for n in sorted(nodes, key=lambda n: n.lft)]
    by_idx = [n.name for n in sorted(nodes, key=lambda n: n.idx)]
    assert by_lft == by_idx, "lft order and idx order must agree"
    return by_lft


def test_reorder_roots_after_last():
    repo, sink, actor = _sheet("A", "B", "C")
    _move(repo, sink, actor, "A", None, "C")
    assert _children(repo, None) == ["B", "C", "A"]


def test_reorder_roots_to_middle():
    repo, sink, actor = _sheet("A", "B", "C")
    _move(repo, sink, actor, "C", None, "A")
    assert _children(repo, None) == ["A", "C", "B"]


def test_after_null_moves_to_front():
    repo, sink, actor = _sheet("A", "B", "C")
    _move(repo, sink, actor, "C", None, None)
    assert _children(repo, None) == ["C", "A", "B"]


def test_reorder_within_a_parent():
    repo, sink, actor = _sheet("P", children={"P": ["x", "y", "z"]})
    _move(repo, sink, actor, "x", "P", "z")
    assert _children(repo, "P") == ["y", "z", "x"]
    _move(repo, sink, actor, "z", "P", None)
    assert _children(repo, "P") == ["z", "y", "x"]


def test_reparent_lands_at_the_anchor():
    repo, sink, actor = _sheet("P", "Q", children={"P": ["x"], "Q": ["m", "n"]})
    _move(repo, sink, actor, "x", "Q", "m")
    assert _children(repo, "Q") == ["m", "x", "n"]
    assert _children(repo, "P") == []


def test_reparent_with_null_after_goes_first():
    repo, sink, actor = _sheet("P", "Q", children={"P": ["x"], "Q": ["m", "n"]})
    _move(repo, sink, actor, "x", "Q", None)
    assert _children(repo, "Q") == ["x", "m", "n"]


def test_anchor_that_is_not_a_sibling_appends():
    repo, sink, actor = _sheet("P", "Q", children={"P": ["x"], "Q": ["m", "n"]})
    _move(repo, sink, actor, "x", "Q", "P")
    assert _children(repo, "Q") == ["m", "n", "x"]


def test_moved_subtree_keeps_its_children():
    repo, sink, actor = _sheet("A", "B", children={"A": ["a1", "a2"]})
    _move(repo, sink, actor, "A", None, "B")
    assert _children(repo, None) == ["B", "A"]
    assert _children(repo, "A") == ["a1", "a2"]
    a = repo.get_node("A")
    for kid in ("a1", "a2"):
        k = repo.get_node(kid)
        assert a.lft < k.lft and k.rgt < a.rgt


def test_order_survives_later_inserts():
    repo, sink, actor = _sheet("A", "B", "C")
    _move(repo, sink, actor, "A", None, "C")
    out = execute_action("addNode", {"sheet": "S", "parent": None}, actor, repo, sink)
    new = out.data["node"]
    assert _children(repo, None) == ["B", "C", "A", new]


def test_add_node_after_anchor():
    repo, sink, actor = _sheet("A", "B", "C")
    out = execute_action("addNode", {"sheet": "S", "parent": None, "after": "A"}, actor, repo, sink)
    assert _children(repo, None) == ["A", out.data["node"], "B", "C"]
