"""create_all adds columns that a pre-existing table is missing.

Deployed databases already have a ``nodes`` table without ``idx``; create_all
alone would leave it that way and every node query would fail on the missing
column. Startup must add it, keep the existing rows, and be safe to re-run.
"""

from __future__ import annotations

import sqlalchemy as sa
from arbor.standalone import models as m
from arbor.standalone.db import create_all, make_engine


def _legacy_nodes_table(engine):
    with engine.begin() as conn:
        conn.execute(
            sa.text(
                "CREATE TABLE nodes (name VARCHAR(140) PRIMARY KEY, creation DATETIME, "
                "modified DATETIME, sheet VARCHAR(140), parent VARCHAR(140), "
                "lft INTEGER, rgt INTEGER)"
            )
        )
        conn.execute(
            sa.text(
                "INSERT INTO nodes (name, creation, modified, sheet, parent, lft, rgt) "
                "VALUES ('n1', '2026-01-01 00:00:00', '2026-01-01 00:00:00', 'S', NULL, 1, 2)"
            )
        )


def test_missing_idx_is_added_and_rows_survive(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    _legacy_nodes_table(engine)

    create_all(engine)
    create_all(engine)  # idempotent

    cols = {c["name"] for c in sa.inspect(engine).get_columns("nodes")}
    assert "idx" in cols
    with sa.orm.Session(engine) as s:
        row = s.get(m.Node, "n1")
        assert row is not None and row.idx == 0
