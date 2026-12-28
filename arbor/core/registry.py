"""The capability registry — the single Python source of truth for everything
Arbor can do (ARCHITECTURE §4, CAPABILITIES.md).

All 44 capabilities are declared here as ``Capability`` records. Four consumers
read this ONE registry: Web ``executeAction``, auto-exposed REST methods, the
Tree Event stream (webhooks + notifications), and the LLM agent via
``get_llm_tools()`` (filtered by ``is_exposed_to_llm``).

ZERO frappe imports.
"""

from __future__ import annotations

from typing import Any

from . import handlers
from .types import (
    Axis,
    Capability,
    Operation,
    TargetKind,
    UnknownCapabilityError,
)

# ---------------------------------------------------------------------------
# Params schemas (JSON-schema style, CAPABILITIES.md). Kept inline so a
# capability's contract is co-located with its declaration.
# ---------------------------------------------------------------------------
_S_SNAPSHOT = {
    "type": "object",
    "required": ["sheet"],
    "properties": {"sheet": {"type": "string"}},
}
# --- explore (bounded LLM read API) schemas -------------------------------
_S_SHEET_OVERVIEW = {
    "type": "object",
    "required": ["sheet"],
    "properties": {"sheet": {"type": "string"}},
}
# getSheetDefinition — the cheap schema/config (governance) read: columns +
# process, NO rows. A sheet id is the only argument.
_S_SHEET_DEFINITION = {
    "type": "object",
    "required": ["sheet"],
    "properties": {"sheet": {"type": "string"}},
}
_S_LIST_CHILDREN = {
    "type": "object",
    "required": ["sheet"],
    "properties": {
        "sheet": {"type": "string"},
        "parent": {"type": ["string", "null"]},
        "cursor": {"type": ["string", "null"]},
        "limit": {"type": "number", "default": 50},
    },
}
_S_GET_SUBTREE = {
    "type": "object",
    "required": ["sheet", "node"],
    "properties": {
        "sheet": {"type": "string"},
        "node": {"type": "string"},
        "depth": {"type": "number", "default": 1},
        "cursor": {"type": ["string", "null"]},
        "limit": {"type": "number", "default": 50},
    },
}
_S_GET_NODE = {
    "type": "object",
    "required": ["sheet", "node"],
    "properties": {
        "sheet": {"type": "string"},
        "node": {"type": "string"},
    },
}
_S_SEARCH_NODES = {
    "type": "object",
    "required": ["sheet", "query"],
    "properties": {
        "sheet": {"type": "string"},
        "query": {"type": "string"},
        "column": {"type": ["string", "null"]},
        "cursor": {"type": ["string", "null"]},
        "limit": {"type": "number", "default": 50},
    },
}
_S_GET_CELLS = {
    "type": "object",
    "required": ["sheet", "nodes", "columns"],
    "properties": {
        "sheet": {"type": "string"},
        "nodes": {"type": "array", "items": {"type": "string"}},
        "columns": {"type": "array", "items": {"type": "string"}},
    },
}
_S_ADD_NODE = {
    "type": "object",
    "required": ["sheet", "parent"],
    "properties": {
        "sheet": {"type": "string"},
        "parent": {"type": ["string", "null"]},
        "after": {
            "type": ["string", "null"],
            "description": (
                "Id of a sibling under `parent`; the new node is placed immediately "
                "after it. Omitted/null appends the node last among its siblings."
            ),
        },
        "values": {"type": "object"},
    },
}
_S_UPDATE_CELL = {
    "type": "object",
    "required": ["sheet", "node", "column", "value"],
    "properties": {
        "sheet": {"type": "string"},
        "node": {"type": "string"},
        "column": {"type": "string"},
        "value": {},
        # Feature 1 — optional optimistic-concurrency guard. Present -> the write
        # is rejected with VERSION_CONFLICT if the stored cell version moved;
        # absent -> blind overwrite (opt-in, preserves today's behavior).
        "base_version": {"type": "integer", "minimum": 0},
    },
}
_S_MOVE_NODE = {
    "type": "object",
    "required": ["sheet", "node", "new_parent"],
    "properties": {
        "sheet": {"type": "string"},
        "node": {"type": "string"},
        "new_parent": {"type": ["string", "null"]},
        "after": {
            "type": ["string", "null"],
            "description": (
                "Id of a sibling under `new_parent`; the node is placed immediately "
                "after it. Omitted/null places it FIRST among its new siblings. An id "
                "that is not a sibling under `new_parent` places it last."
            ),
        },
        # Feature 1 — optional vanished-anchor guard for concurrent moves.
        "expected_revision": {"type": ["string", "null"]},
    },
}
_S_DELETE_NODE = {
    "type": "object",
    "required": ["sheet", "node"],
    "properties": {
        "sheet": {"type": "string"},
        "node": {"type": "string"},
        "cascade": {"type": "boolean", "default": True},
    },
}
_S_CREATE_SHEET = {
    "type": "object",
    "required": ["title"],
    "properties": {
        "title": {"type": "string"},
        "name": {"type": ["string", "null"]},
        # aliases for the default LABEL column's text (mirror the create_sheet shim).
        "label_column": {"type": ["string", "null"]},
        "first_column": {"type": ["string", "null"]},
    },
}
_S_ADD_COLUMN = {
    "type": "object",
    "required": ["sheet", "field", "label", "type"],
    "properties": {
        "sheet": {"type": "string"},
        "field": {"type": "string"},
        "label": {"type": "string"},
        "type": {
            "enum": [
                "text",
                "multiline-text",
                "number",
                "single-select-split",
                "multi-select-split",
            ]
        },
        "options": {"type": ["object", "null"]},
        "column_owner": {"type": "string"},
        "is_label": {"type": "boolean", "default": False},
        # Stored position, NOT a per-viewer overlay: the new column lands
        # immediately to the right of ``after`` for everyone (API + agents
        # included). Names an existing column of the same sheet by its `field`
        # key or its column id — the LLM contract only ever sees fields, so
        # both resolve. Omitted => appended last.
        "after": {
            "type": ["string", "null"],
            "description": (
                "Insert the new column immediately to the RIGHT of this existing "
                "column of the same sheet, given by its field key or its column id. "
                "Omit to append the new column last. A column that is not in the "
                "sheet is a validation error (400), never a suggestion."
            ),
        },
    },
}
_S_SET_COLUMN_ORDER = {
    "type": "object",
    "required": ["sheet", "order"],
    "properties": {
        "sheet": {"type": "string"},
        # The SHARED baseline order, not a per-viewer overlay: whatever this
        # writes is what every viewer, the API and every agent reads back from
        # the column list. Completeness is required on purpose — see the
        # description (skill.md ships it verbatim to external agents).
        "order": {
            "type": "array",
            "items": {"type": "string"},
            "description": (
                "The COMPLETE left-to-right ordering of the sheet's non-label "
                "columns, each named by its field key or its column id. Every "
                "non-label column must appear exactly once: an unknown name, a "
                "duplicate, or a list that omits any of them is a validation "
                "error (400), never a suggestion — a partial list has no single "
                "obvious meaning, so the contract is deterministic instead of "
                "convenient. The label column is always the first column and is "
                "never reorderable, so naming it here is also a 400. "
                "Completeness is measured against the WHOLE sheet, so a caller "
                "who cannot read every column cannot satisfy it — the error "
                "then names only the columns you may read, and says the rest "
                "exist without identifying them."
            ),
        },
    },
}
_S_UPDATE_COLUMN = {
    "type": "object",
    "required": ["sheet", "column"],
    "properties": {
        "sheet": {"type": "string"},
        "column": {"type": "string"},
        "patch": {"type": "object"},
    },
}
_S_SUGGEST = {
    "type": "object",
    "required": ["sheet", "target_kind", "operation", "payload"],
    "properties": {
        "sheet": {"type": "string"},
        "target_kind": {"enum": ["node-structure", "cell-value", "column-schema"]},
        "operation": {"enum": ["add", "update", "move", "delete"]},
        "payload": {"type": "object"},
    },
}
_S_SUGGEST_BATCH = {
    "type": "object",
    "required": ["sheet", "changes"],
    "properties": {
        "sheet": {"type": "string"},
        "changes": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["action", "params"],
                "properties": {
                    "action": {"type": "string"},
                    "params": {"type": "object"},
                },
            },
        },
    },
}
_S_CR_DECISION = {
    "type": "object",
    "required": ["change_request"],
    "properties": {
        "change_request": {"type": "string"},
        "comment": {"type": "string"},
    },
}
_S_SUBSCRIBE = {
    "type": "object",
    "required": ["scope", "target", "event_types", "delivery"],
    "properties": {
        "subscriber": {"type": "string"},
        "scope": {"enum": ["sheet", "branch", "column"]},
        "target": {"type": "string"},
        "event_types": {"type": "array", "items": {"type": "string"}},
        "delivery": {"enum": ["in-app", "email", "webhook"]},
        "requires_ack": {"type": "boolean", "default": False},
    },
}
_S_UNSUBSCRIBE = {
    "type": "object",
    "required": ["subscription"],
    "properties": {"subscription": {"type": "string"}},
}
_S_ACK = {
    "type": "object",
    "required": ["notification"],
    "properties": {"notification": {"type": "string"}},
}
_S_DELEGATE = {
    "type": "object",
    "required": ["sheet", "branch_root", "grantee"],
    "properties": {
        "sheet": {"type": "string"},
        "branch_root": {"type": "string"},
        "grantee": {"type": "string"},
    },
}
_S_REVOKE = {
    "type": "object",
    "required": ["branch_grant"],
    "properties": {"branch_grant": {"type": "string"}},
}
_S_GRANT_COLUMN = {
    "type": "object",
    "required": ["sheet", "column"],
    "properties": {
        "sheet": {"type": "string"},
        "column": {"type": "string"},
        "column_owner": {"type": "string"},
        "editors": {"type": "array", "items": {"type": "string"}},
    },
}
_S_INTERNAL_RESET = {
    "type": "object",
    "required": ["sheet"],
    "properties": {"sheet": {"type": "string"}, "confirm": {"const": True}},
}
# --- role management (Feature: roles) -------------------------------------
_S_ASSIGN_ROLE = {
    "type": "object",
    "required": ["role", "grantee"],
    "properties": {"role": {"type": "string"}, "grantee": {"type": "string"}},
}
_S_REVOKE_ROLE = {
    "type": "object",
    "required": ["role", "grantee"],
    "properties": {"role": {"type": "string"}, "grantee": {"type": "string"}},
}
_S_APPLY_FOR_ROLE = {
    "type": "object",
    "required": ["role"],
    "properties": {"role": {"type": "string"}, "justification": {"type": "string"}},
}
_S_ROLE_APP_DECISION = {
    "type": "object",
    "required": ["role_application"],
    "properties": {
        "role_application": {"type": "string"},
        "comment": {"type": "string"},
    },
}
# --- impersonation (Area 1) -----------------------------------------------
_S_BEGIN_IMPERSONATION = {
    "type": "object",
    "required": ["impersonated_user"],
    "properties": {
        "impersonated_user": {"type": "string"},
        "reason": {"type": "string"},
    },
}
_S_END_IMPERSONATION = {
    "type": "object",
    "properties": {},
}
# --- process / SLA (Area 3) -----------------------------------------------
_S_DEFINE_PROCESS = {
    "type": "object",
    "required": ["sheet", "rules"],
    "properties": {
        "sheet": {"type": "string"},
        "title": {"type": "string"},
        "rules": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["trigger_kind", "expected_columns"],
                "properties": {
                    "rule_key": {"type": "string"},
                    "label": {"type": "string"},
                    "trigger_kind": {"enum": ["row", "column"]},
                    "trigger_column": {"type": ["string", "null"]},
                    "trigger_columns": {
                        "type": "array",
                        "items": {"type": "string"},
                    },
                    "trigger_join": {"enum": ["any", "all"]},
                    "trigger_op": {"enum": ["created", "updated", "created-or-updated"]},
                    "expected_columns": {
                        "type": "array",
                        "items": {"type": "string"},
                    },
                    "within_seconds": {"type": "integer", "minimum": 0},
                    "notify_on_expect": {"type": "boolean"},
                },
            },
        },
        "row_scope": {"enum": ["root-children", "all-nodes", "depth"]},
        "sla_breach_notify": {"type": "boolean"},
    },
}
_S_PROCESS_TOGGLE = {
    "type": "object",
    "required": ["sheet"],
    "properties": {"sheet": {"type": "string"}},
}
_S_START_PROCESS_RUN = {
    "type": "object",
    "required": ["sheet", "node"],
    "properties": {"sheet": {"type": "string"}, "node": {"type": "string"}},
}
# --- per-cell comments (Area 2). Non-tree collaboration WRITE caps routed through
# the ONE executor (mirror the impersonation/subscribe control caps: axis=NONE,
# emits=(), executor-gated). addComment posts on a cell (or replies via
# parent_comment); resolveComment settles/reopens a thread (resolved=false =
# reopen); deleteComment SOFT-deletes (tombstone) for audit. list_cell_comments
# stays a non-capability read shim (like list_notifications).
_S_ADD_COMMENT = {
    "type": "object",
    "required": ["sheet", "node", "column", "body"],
    "properties": {
        "sheet": {"type": "string"},
        "node": {"type": "string"},
        "column": {"type": "string"},
        "body": {"type": "string"},
        "parent_comment": {"type": ["string", "null"]},
        "mentions": {"type": "array", "items": {"type": "string"}},
    },
}
_S_RESOLVE_COMMENT = {
    "type": "object",
    "required": ["comment", "resolved"],
    "properties": {
        "comment": {"type": "string"},
        "resolved": {"type": "boolean"},
    },
}
_S_DELETE_COMMENT = {
    "type": "object",
    "required": ["comment"],
    "properties": {"comment": {"type": "string"}},
}


# ---------------------------------------------------------------------------
# The 44 capabilities.
# ---------------------------------------------------------------------------
_CAPABILITIES: tuple[Capability, ...] = (
    Capability(
        id="getSheetSnapshot",
        name="Get sheet snapshot",
        params_schema=_S_SNAPSHOT,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="reader_can_view_sheet",
        emits=(),
        handler=None,  # read path; executor short-circuits to the serializer
    ),
    # --- explore: bounded, navigable LLM read API ------------------------
    Capability(
        id="getSheetOverview",
        name="Get sheet overview",
        params_schema=_S_SHEET_OVERVIEW,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="reader_can_view_sheet",
        emits=(),
        handler=None,  # read path; executor routes to explore.sheet_overview
    ),
    # The cheap schema/config (governance) read — columns + process, NO row/cell
    # data (mirrors getSheetOverview: a pure read, Axis.NONE, emits nothing). Both
    # the human Sheet-Settings panel and the LLM agent read this ONE capability.
    Capability(
        id="getSheetDefinition",
        name="Get sheet definition (schema + governance, no rows)",
        params_schema=_S_SHEET_DEFINITION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="reader_can_view_sheet",
        emits=(),
        handler=None,  # read path; executor routes to explore.sheet_definition
    ),
    Capability(
        id="listChildren",
        name="List children of a node",
        params_schema=_S_LIST_CHILDREN,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="reader_can_view_sheet",
        emits=(),
        handler=None,  # read path; executor routes to explore.list_children
    ),
    Capability(
        id="getSubtree",
        name="Get a bounded subtree window",
        params_schema=_S_GET_SUBTREE,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="reader_can_view_sheet",
        emits=(),
        handler=None,  # read path; executor routes to explore.get_subtree
    ),
    Capability(
        id="getNode",
        name="Get one node with all cells",
        params_schema=_S_GET_NODE,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="reader_can_view_sheet",
        emits=(),
        handler=None,  # read path; executor routes to explore.get_node
    ),
    Capability(
        id="searchNodes",
        name="Search nodes by substring",
        params_schema=_S_SEARCH_NODES,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="reader_can_view_sheet",
        emits=(),
        handler=None,  # read path; executor routes to explore.search_nodes
    ),
    Capability(
        id="getCells",
        name="Get a sparse node x column cell matrix",
        params_schema=_S_GET_CELLS,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="reader_can_view_sheet",
        emits=(),
        handler=None,  # read path; executor routes to explore.get_cells
    ),
    Capability(
        id="addNode",
        name="Add node",
        params_schema=_S_ADD_NODE,
        axis=Axis.STRUCTURE,
        target_kind=TargetKind.NODE_STRUCTURE,
        operation=Operation.ADD,
        is_exposed_to_llm=True,
        acl_rule="resolve_structural_approver(parent)",
        emits=("NODE_CREATED",),
        handler=handlers.add_node_handler,
    ),
    Capability(
        id="updateCell",
        name="Update cell value",
        params_schema=_S_UPDATE_CELL,
        axis=Axis.COLUMN,
        target_kind=TargetKind.CELL_VALUE,
        operation=Operation.UPDATE,
        is_exposed_to_llm=True,
        acl_rule="resolve_column_approvers(column)",
        emits=("NODE_VALUE_UPDATED",),
        handler=handlers.update_cell_handler,
    ),
    Capability(
        id="moveNode",
        name="Move node",
        params_schema=_S_MOVE_NODE,
        axis=Axis.STRUCTURE,
        target_kind=TargetKind.NODE_STRUCTURE,
        operation=Operation.MOVE,
        is_exposed_to_llm=True,
        acl_rule="resolve_structural_approver(src) AND (dest)",
        emits=("NODE_MOVED",),
        handler=handlers.move_node_handler,
    ),
    Capability(
        id="deleteNode",
        name="Delete node",
        params_schema=_S_DELETE_NODE,
        axis=Axis.STRUCTURE,
        target_kind=TargetKind.NODE_STRUCTURE,
        operation=Operation.DELETE,
        is_exposed_to_llm=True,
        acl_rule="resolve_structural_approver(node)",
        emits=("NODE_DELETED",),
        handler=handlers.delete_node_handler,
    ),
    # --- sheet bootstrap (self-service create). A CONTROL cap (Axis.NONE,
    # target/op NONE) routed through the ONE executor like subscribe/impersonation:
    # any authenticated non-Guest may create a sheet (a permissive "authenticated"
    # self-service gate, NOT admin-only), and the CREATOR becomes its
    # structural_owner. Emits NO Tree Event (emits=() — the closed 11-event set is
    # preserved; the Tree Sheet row is the record). is_exposed_to_llm=True so the
    # workspace agent can create a sheet FIRST and thread its id into later tools.
    Capability(
        id="createSheet",
        name="Create a new sheet (self-service bootstrap)",
        params_schema=_S_CREATE_SHEET,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="authenticated (any non-Guest may create; creator becomes structural_owner)",
        emits=(),  # no Tree Event — the Tree Sheet row is the record
        handler=handlers.create_sheet_handler,
    ),
    Capability(
        id="addColumn",
        name="Add column",
        params_schema=_S_ADD_COLUMN,
        axis=Axis.META,
        target_kind=TargetKind.COLUMN_SCHEMA,
        operation=Operation.ADD,
        is_exposed_to_llm=True,
        acl_rule="sheet.structural_owner (column_creation policy)",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.add_column_handler,
        # `after` is resolved (and a bad anchor refused) before the executor's
        # authorize-or-suggest branch, so the 400 below holds for every caller.
        resolve_params=handlers.resolve_add_column_params,
    ),
    # The shared column ORDER. A viewer's drag reorders only their own view
    # (presentation state, zero round-trips); this capability is the explicit
    # "save it for everyone" — the stored order the API and external agents
    # read. Gated like addColumn (sheet structural_owner, the column_creation
    # policy) rather than per-column approvers: the order is a sheet-level
    # property, so no single column owner can own it.
    Capability(
        id="setColumnOrder",
        name="Set the shared column order",
        params_schema=_S_SET_COLUMN_ORDER,
        axis=Axis.META,
        target_kind=TargetKind.COLUMN_SCHEMA,
        operation=Operation.UPDATE,
        is_exposed_to_llm=True,
        acl_rule="sheet.structural_owner (column_creation policy)",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.set_column_order_handler,
        # `order` is resolved (and a bad list refused) before the executor's
        # authorize-or-suggest branch, so the 400 above holds for every caller.
        resolve_params=handlers.resolve_set_column_order_params,
    ),
    Capability(
        id="updateColumn",
        name="Update column",
        params_schema=_S_UPDATE_COLUMN,
        axis=Axis.META,
        target_kind=TargetKind.COLUMN_SCHEMA,
        operation=Operation.UPDATE,
        is_exposed_to_llm=True,
        acl_rule="resolve_column_approvers(column)",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.update_column_handler,
        # A principal no slot can honor is a 400 on BOTH branches, so it cannot
        # be filed as a Change Request whose approval could only ever raise.
        resolve_params=handlers.resolve_column_principal_params,
    ),
    Capability(
        id="deleteColumn",
        name="Delete column",
        params_schema=_S_UPDATE_COLUMN,
        axis=Axis.META,
        target_kind=TargetKind.COLUMN_SCHEMA,
        operation=Operation.DELETE,
        is_exposed_to_llm=True,
        acl_rule="resolve_column_approvers(column)",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.delete_column_handler,
    ),
    Capability(
        id="suggestChange",
        name="Suggest a change",
        params_schema=_S_SUGGEST,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,  # taken from payload at runtime
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="always_allowed",
        emits=("CHANGE_PROPOSED",),
        handler=None,  # handled by executor/change_request (explicit CR creation)
    ),
    Capability(
        id="suggestChanges",
        name="Suggest a batch of changes",
        params_schema=_S_SUGGEST_BATCH,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="always_allowed",
        # One Change Request bundling N changes, reviewed/approved/applied
        # atomically; each change re-resolves to its own approver.
        emits=("CHANGE_PROPOSED",),
        handler=None,  # handled by executor/change_request (batch CR creation)
    ),
    Capability(
        id="approveChange",
        name="Approve a change request",
        params_schema=_S_CR_DECISION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="actor == cr.resolved_approver (or column editor)",
        emits=("CHANGE_APPROVED",),
        handler=None,  # change_request.approve
    ),
    Capability(
        id="rejectChange",
        name="Reject a change request",
        params_schema=_S_CR_DECISION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="actor == cr.resolved_approver (or column editor)",
        emits=("CHANGE_REJECTED",),
        handler=None,  # change_request.reject
    ),
    Capability(
        id="withdrawChange",
        name="Withdraw a change request",
        params_schema=_S_CR_DECISION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="actor == cr.requester",
        emits=("CHANGE_REJECTED",),  # status=withdrawn; payload.reason="withdrawn"
        handler=None,  # change_request.withdraw
    ),
    Capability(
        id="subscribe",
        name="Subscribe",
        params_schema=_S_SUBSCRIBE,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="self_subscribe_or_admin",
        emits=("SUBSCRIPTION_CHANGED",),
        handler=None,  # executor.subscribe
    ),
    Capability(
        id="unsubscribe",
        name="Unsubscribe",
        params_schema=_S_UNSUBSCRIBE,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="owner_of_subscription",
        emits=("SUBSCRIPTION_CHANGED",),
        handler=None,  # executor.unsubscribe
    ),
    Capability(
        id="acknowledge",
        name="Acknowledge a notification",
        params_schema=_S_ACK,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="recipient_of_notification",
        emits=(),  # creates Acknowledgement row; no Tree Event
        handler=None,  # executor.acknowledge
    ),
    Capability(
        id="delegateBranch",
        name="Delegate a branch",
        params_schema=_S_DELEGATE,
        axis=Axis.STRUCTURE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="resolve_structural_approver(branch_root)",
        emits=("DELEGATION_CHANGED",),
        handler=handlers.delegate_branch_handler,
    ),
    Capability(
        id="revokeDelegation",
        name="Revoke a delegation",
        params_schema=_S_REVOKE,
        axis=Axis.STRUCTURE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="granted_by_or_ancestor_structural_owner",
        emits=("DELEGATION_CHANGED",),
        handler=handlers.revoke_delegation_handler,
    ),
    Capability(
        id="grantColumn",
        name="Grant column ownership",
        params_schema=_S_GRANT_COLUMN,
        axis=Axis.COLUMN,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="current_column_owner_or_sheet_structural_owner",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.grant_column_handler,
        resolve_params=handlers.resolve_column_principal_params,
    ),
    Capability(
        id="internalReset",
        name="Internal reset (administrative)",
        params_schema=_S_INTERNAL_RESET,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=False,  # the ONLY hidden capability
        acl_rule="system_or_admin_only",
        emits=(),  # never on the append-only Tree Event stream
        handler=handlers.internal_reset_handler,
    ),
    # --- role management (Feature: roles). All Axis.NONE control caps; the
    # lifecycle lives in core.role_app, dispatched by the executor. They reuse
    # DELEGATION_CHANGED (op-discriminated) so the closed 11-event set is intact.
    Capability(
        id="assignRole",
        name="Assign a role to a user (admin)",
        params_schema=_S_ASSIGN_ROLE,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=False,  # agent must never self-escalate privilege
        acl_rule="admin_only",
        emits=("DELEGATION_CHANGED",),
        handler=None,  # role_app.assign via executor
    ),
    Capability(
        id="revokeRole",
        name="Revoke a role from a user (admin)",
        params_schema=_S_REVOKE_ROLE,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=False,
        acl_rule="admin_only",
        emits=("DELEGATION_CHANGED",),
        handler=None,  # role_app.revoke via executor
    ),
    Capability(
        id="applyForRole",
        name="Apply for a role",
        params_schema=_S_APPLY_FOR_ROLE,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,  # safe: still requires admin approval
        acl_rule="role_is_applicable",
        emits=("DELEGATION_CHANGED",),
        handler=None,  # role_app.create_application via executor
    ),
    Capability(
        id="approveRoleApplication",
        name="Approve a role application (admin)",
        params_schema=_S_ROLE_APP_DECISION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=False,
        acl_rule="admin_only",
        emits=("DELEGATION_CHANGED",),
        handler=None,  # role_app.approve_application via executor
    ),
    Capability(
        id="rejectRoleApplication",
        name="Reject a role application (admin)",
        params_schema=_S_ROLE_APP_DECISION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=False,
        acl_rule="admin_only",
        emits=("DELEGATION_CHANGED",),
        handler=None,  # role_app.reject_application via executor
    ),
    Capability(
        id="withdrawRoleApplication",
        name="Withdraw a role application",
        params_schema=_S_ROLE_APP_DECISION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,  # requester-only, harmless
        acl_rule="requester_only",
        emits=("DELEGATION_CHANGED",),
        handler=None,  # role_app.withdraw_application via executor
    ),
    # --- impersonation (Area 1). Admin-only, non-LLM CONTROL caps that emit NO
    # Tree Event — the Arbor Impersonation Session row is the audit record. Gated
    # in executor._ADMIN_IMPERSONATION_CAPS (admin authority computed from the REAL
    # user before the overlay applies), so an agent/non-admin can never call them.
    Capability(
        id="beginImpersonation",
        name="Begin acting as another user (admin)",
        params_schema=_S_BEGIN_IMPERSONATION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=False,  # agents must NEVER impersonate
        acl_rule="admin_only",
        emits=(),  # the Arbor Impersonation Session row is the record
        handler=None,  # executor._dispatch_impersonation
    ),
    Capability(
        id="endImpersonation",
        name="Stop acting as another user (admin)",
        params_schema=_S_END_IMPERSONATION,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=False,
        acl_rule="admin_only",
        emits=(),
        handler=None,  # executor._dispatch_impersonation
    ),
    # --- process / SLA (Area 3). Axis.META, structural-owner gated (a non-owner's
    # define/enable/disable becomes a Change Request routed to the owner — govern-
    # ance parity for free), LLM-exposed. They reuse COLUMN_CONFIG_UPDATED with an
    # op discriminator so the closed 11-event set is intact. Runtime stage advance
    # + SLA sweep are dispatch-lane side effects, deliberately NOT capabilities.
    Capability(
        id="defineProcess",
        name="Define a per-sheet process (trigger->expectation rule DAG + SLA)",
        params_schema=_S_DEFINE_PROCESS,
        axis=Axis.META,
        target_kind=TargetKind.COLUMN_SCHEMA,
        operation=Operation.UPDATE,
        is_exposed_to_llm=True,
        acl_rule="sheet.structural_owner (process-define policy)",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.define_process_handler,
    ),
    Capability(
        id="enableProcess",
        name="Enable a sheet's process",
        params_schema=_S_PROCESS_TOGGLE,
        axis=Axis.META,
        target_kind=TargetKind.COLUMN_SCHEMA,
        operation=Operation.UPDATE,
        is_exposed_to_llm=True,
        acl_rule="sheet.structural_owner",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.enable_process_handler,
    ),
    Capability(
        id="disableProcess",
        name="Disable a sheet's process",
        params_schema=_S_PROCESS_TOGGLE,
        axis=Axis.META,
        target_kind=TargetKind.COLUMN_SCHEMA,
        operation=Operation.UPDATE,
        is_exposed_to_llm=True,
        acl_rule="sheet.structural_owner",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.disable_process_handler,
    ),
    Capability(
        id="startProcessRun",
        name="Manually start a process run for a row",
        params_schema=_S_START_PROCESS_RUN,
        axis=Axis.META,
        target_kind=TargetKind.COLUMN_SCHEMA,
        operation=Operation.UPDATE,
        is_exposed_to_llm=True,
        acl_rule="sheet.structural_owner",
        emits=("COLUMN_CONFIG_UPDATED",),
        handler=handlers.start_process_run_handler,
    ),
    # --- per-cell comments (Area 2). Promoted from whitelisted shims to registry
    # capabilities routed through the ONE executor — mirroring the impersonation /
    # subscribe control caps: Axis.NONE, emit NO Tree Event (the Arbor Cell Comment
    # row — a complete audit record with real_user/impersonated_as + soft-delete
    # tombstone — IS the record). is_exposed_to_llm=True (FULL agent access: the
    # LLM may read/post/resolve/delete). Authorized uniformly in the executor via
    # the acl comment authority resolver; they ALWAYS execute or deny (403) — a
    # comment cap NEVER becomes a Change Request (like the control caps).
    Capability(
        id="addComment",
        name="Post a comment on a cell (or reply to a thread)",
        params_schema=_S_ADD_COMMENT,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="can_read_column(sheet, column)",
        emits=(),  # the Arbor Cell Comment row is the record; no Tree Event
        handler=handlers.add_comment_handler,
    ),
    Capability(
        id="resolveComment",
        name="Resolve or reopen a comment thread",
        params_schema=_S_RESOLVE_COMMENT,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="resolve_column_approvers(column)",
        emits=(),
        handler=handlers.resolve_comment_handler,
    ),
    Capability(
        id="deleteComment",
        name="Delete a comment (soft-delete tombstone)",
        params_schema=_S_DELETE_COMMENT,
        axis=Axis.NONE,
        target_kind=TargetKind.NONE,
        operation=Operation.NONE,
        is_exposed_to_llm=True,
        acl_rule="author OR resolve_column_approvers(column)",
        emits=(),
        handler=handlers.delete_comment_handler,
    ),
)

_REGISTRY: dict[str, Capability] = {c.id: c for c in _CAPABILITIES}


def all_capabilities() -> tuple[Capability, ...]:
    """Every registered capability, declaration order preserved."""
    return _CAPABILITIES


def get_capability(action_id: str) -> Capability:
    try:
        return _REGISTRY[action_id]
    except KeyError as exc:
        raise UnknownCapabilityError(f"No capability registered: {action_id!r}") from exc


def has_capability(action_id: str) -> bool:
    return action_id in _REGISTRY


def to_llm_tool(cap: Capability) -> dict[str, Any]:
    """Render one capability as a LiteLLM/Claude tool definition from its
    ``params_schema``."""
    return {
        "type": "function",
        "function": {
            "name": cap.id,
            "description": cap.name,
            "parameters": cap.params_schema,
        },
    }


def get_llm_tools() -> list[dict[str, Any]]:
    """The registry filtered to ``is_exposed_to_llm`` and rendered as tool defs
    (CAPABILITIES.md ``getLLMTools()`` contract). ``internalReset`` is excluded.
    """
    return [to_llm_tool(c) for c in _CAPABILITIES if c.is_exposed_to_llm]
