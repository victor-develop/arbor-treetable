"""A suggestion filed against a column's FIELD key stays visible in the inbox.

updateCell accepts a column by id or by field key. The review inbox filters
change requests by read access; it must recognise both spellings, or every
suggestion an API caller or agent files by field key silently disappears.
The filter must still hide columns the reader may not see, whichever spelling
the request used.
"""

from __future__ import annotations

from arbor.core.executor import execute_action
from arbor.core.explore import visible_change_requests
from arbor.core.testing import InMemoryRepository, RecordingEventSink
from arbor.core.types import Actor, ActorType

OWNER = "owner@example.com"
MAYA = "maya@example.com"


def _sheet():
    repo = InMemoryRepository()
    repo.add_sheet("S", structural_owner=OWNER)
    repo.add_column("c-title", "S", "title", OWNER, is_label=True)
    repo.add_column("c-due", "S", "due", MAYA)
    repo.add_column("c-secret", "S", "secret", MAYA, read_level="owner-only")
    repo.add_node("n1", "S", None)
    return repo, RecordingEventSink()


def _suggest(repo, sink, actor, column):
    out = execute_action(
        "updateCell", {"sheet": "S", "node": "n1", "column": column, "value": "x"}, actor, repo, sink
    )
    assert out.kind == "suggested"
    cr = repo.get_change_request(out.change_request)
    return {"name": cr["name"], "payload": cr.get("payload") or {}, "changes": cr.get("changes") or []}


def test_field_key_suggestion_is_visible():
    repo, sink = _sheet()
    owner = Actor(OWNER, ActorType.HUMAN)
    row = _suggest(repo, sink, owner, "due")
    assert [r["name"] for r in visible_change_requests(repo, "S", owner, [row])] == [row["name"]]


def test_column_id_suggestion_is_visible():
    repo, sink = _sheet()
    owner = Actor(OWNER, ActorType.HUMAN)
    row = _suggest(repo, sink, owner, "c-due")
    assert [r["name"] for r in visible_change_requests(repo, "S", owner, [row])] == [row["name"]]


def test_unreadable_column_stays_hidden_by_either_spelling():
    repo, sink = _sheet()
    maya = Actor(MAYA, ActorType.HUMAN)
    outsider = Actor("nobody@example.com", ActorType.HUMAN)
    rows = []
    for column in ("secret", "c-secret"):
        rows.append(_suggest(repo, sink, Actor(OWNER, ActorType.HUMAN), column))
    assert visible_change_requests(repo, "S", outsider, rows) == []
    assert len(visible_change_requests(repo, "S", maya, rows)) == 2
