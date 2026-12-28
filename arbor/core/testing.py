"""Pure in-memory test doubles for the core seams.

Used by the bench-free core tests AND by downstream lanes that want to exercise
``execute_action`` without a Frappe site. NestedSet semantics (lft/rgt) are
emulated so the ACL ancestor/descendant walks behave exactly as the adapter's.

Nothing here imports frappe.
"""

from __future__ import annotations

import itertools
from dataclasses import dataclass, field
from typing import Any, Optional

from .ports import LLMProvider
from .types import StaleVersionError, TreeEvent


# ---------------------------------------------------------------------------
# View objects (duck-typed to the *View protocols in ports.py)
# ---------------------------------------------------------------------------
@dataclass
class _Sheet:
    name: str
    structural_owner: str
    settings: dict[str, Any] = field(default_factory=dict)
    title: str = ""


@dataclass
class _Node:
    name: str
    sheet: str
    parent: Optional[str]
    lft: int = 0
    rgt: int = 0
    idx: int = 0


# Sentinel for "no anchor given — append last" (distinct from after=None,
# which means "first among siblings").
_APPEND = object()


@dataclass
class _Column:
    name: str
    sheet: str
    field: str
    column_owner: str
    editors: list[str] = field(default_factory=list)
    is_label: bool = False
    label: str = ""
    type: str = "text"
    options: Optional[dict] = None
    read_level: str = "public"
    readers: list[str] = field(default_factory=list)
    # Stored presentation order (the SQL/frappe ``idx`` analog). Defaults to 0
    # for every SEEDED column — deliberately: that is the legacy state both
    # adapters start from, so an insert has to normalize before it positions.
    idx: int = 0


@dataclass
class _Grant:
    name: str
    sheet: str
    branch_root: str
    grantee: str
    granted_by: str
    scope: str = "structure"
    active: bool = True


@dataclass
class _Role:
    name: str
    role: str
    label: str = ""
    applicable: bool = True
    active: bool = True


@dataclass
class _RoleGrant:
    name: str
    role: str
    grantee: str
    granted_by: str
    active: bool = True
    source: str = "admin-grant"
    granted_via: Optional[str] = None


@dataclass
class _ProcessRule:
    """One trigger->expectation rule (process DAG). ``rule_key`` is the stable
    ledger ref an Expectation points back to; ``idx`` is presentation order."""

    rule_key: str
    idx: int
    trigger_kind: str  # 'row' | 'column'
    trigger_op: str  # 'created' | 'updated' | 'created-or-updated'
    expected_columns: list[str] = field(default_factory=list)
    # The trigger SET (1+); ``trigger_column`` is a back-compat alias == [0].
    trigger_columns: list[str] = field(default_factory=list)
    trigger_join: str = "any"  # 'any' | 'all'
    trigger_column: Optional[str] = None
    within_seconds: int = 0
    notify_on_expect: bool = True
    label: Optional[str] = None


@dataclass
class _Comment:
    """An Arbor Cell Comment (Area 2). A complete audit record: ``author`` is the
    EFFECTIVE actor; ``real_user`` / ``impersonated_as`` carry the impersonation
    trace; ``deleted`` is the soft-delete tombstone (row preserved)."""

    name: str
    sheet: str
    node: str
    column: str
    author: str
    body: str
    thread_root: Optional[str] = None
    parent_comment: Optional[str] = None
    mentions: list[str] = field(default_factory=list)
    resolved: bool = False
    resolved_by: Optional[str] = None
    resolved_at: Optional[str] = None
    real_user: Optional[str] = None
    impersonated_as: Optional[str] = None
    deleted: bool = False
    deleted_by: Optional[str] = None
    deleted_at: Optional[str] = None


@dataclass
class _Process:
    name: str
    sheet: str
    title: str = ""
    enabled: bool = False
    row_scope: str = "root-children"
    sla_breach_notify: bool = True
    rules: list[_ProcessRule] = field(default_factory=list)


class InMemoryRepository:
    """A pure Python ``Repository`` with emulated NestedSet bookkeeping."""

    def __init__(self) -> None:
        self.sheets: dict[str, _Sheet] = {}
        self.nodes: dict[str, _Node] = {}
        self.columns: dict[str, _Column] = {}
        self.values: dict[tuple[str, str], Any] = {}
        self.versions: dict[tuple[str, str], int] = {}
        self.grants: dict[str, _Grant] = {}
        self.change_requests: dict[str, dict[str, Any]] = {}
        self.subscriptions: dict[str, dict[str, Any]] = {}
        self.notifications: dict[str, dict[str, Any]] = {}
        self.acknowledgements: dict[str, dict[str, Any]] = {}
        # roles (Feature: role management)
        self.roles: dict[str, _Role] = {}
        self.role_grants: dict[str, _RoleGrant] = {}
        self.role_applications: dict[str, dict[str, Any]] = {}
        self.admins: set[str] = set()
        # impersonation sessions (Area 1)
        self.impersonation_sessions: dict[str, dict[str, Any]] = {}
        # per-cell comments (Area 2, promoted to capabilities)
        self.comments: dict[str, _Comment] = {}
        # process / SLA (Area 3)
        self.processes: dict[str, _Process] = {}  # keyed by process name
        self.process_runs: dict[str, dict[str, Any]] = {}  # keyed by run name
        self._ids = itertools.count(1)

    def _id(self, prefix: str) -> str:
        return f"{prefix}-{next(self._ids)}"

    # --- seeding helpers (used by the canonical fixture) ---
    def add_sheet(self, name: str, structural_owner: str, settings: dict | None = None) -> str:
        self.sheets[name] = _Sheet(name, structural_owner, settings or {})
        return name

    def add_column(
        self,
        name: str,
        sheet: str,
        fieldname: str,
        column_owner: str,
        editors: list[str] | None = None,
        is_label: bool = False,
        type: str = "text",
        read_level: str = "public",
        readers: list[str] | None = None,
    ) -> str:
        self.columns[name] = _Column(
            name=name,
            sheet=sheet,
            field=fieldname,
            column_owner=column_owner,
            editors=list(editors or []),
            is_label=is_label,
            type=type,
            read_level=read_level,
            readers=list(readers or []),
        )
        return name

    def add_node(self, name: str, sheet: str, parent: Optional[str]) -> str:
        self.nodes[name] = _Node(name=name, sheet=sheet, parent=parent)
        self._rebuild_nested_set(sheet)
        return name

    def add_grant(
        self, name: str, sheet: str, branch_root: str, grantee: str, granted_by: str
    ) -> str:
        self.grants[name] = _Grant(name, sheet, branch_root, grantee, granted_by)
        return name

    def seed_value(self, sheet: str, node: str, column: str, value: Any) -> None:
        self.values[(node, column)] = value
        self.versions[(node, column)] = 1

    def add_role(self, role: str, label: str = "", applicable: bool = True, active: bool = True) -> str:
        self.roles[role] = _Role(name=role, role=role, label=label or role, applicable=applicable, active=active)
        return role

    def add_admin(self, user: str) -> None:
        self.admins.add(user)

    def add_role_grant(self, role: str, grantee: str, granted_by: str = "system", source: str = "admin-grant") -> str:
        name = self._id("rgrant")
        self.role_grants[name] = _RoleGrant(name=name, role=role, grantee=grantee, granted_by=granted_by, source=source)
        return name

    # --- NestedSet emulation ---
    def _rebuild_nested_set(self, sheet: str) -> None:
        """Assign lft/rgt by a DFS over parent links (preorder); siblings in
        ``idx`` order, insertion order for ties."""
        children: dict[Optional[str], list[str]] = {}
        for n in sorted(
            (n for n in self.nodes.values() if n.sheet == sheet), key=lambda n: n.idx
        ):
            children.setdefault(n.parent, []).append(n.name)
        counter = itertools.count(1)

        def visit(name: str) -> None:
            node = self.nodes[name]
            node.lft = next(counter)
            for child in children.get(name, []):
                visit(child)
            node.rgt = next(counter)

        for root in children.get(None, []):
            visit(root)

    # --- Repository protocol: reads ---
    def get_sheet(self, sheet: str) -> _Sheet:
        return self.sheets[sheet]

    def get_column(self, sheet: str, column: str) -> _Column:
        if column in self.columns:
            return self.columns[column]
        # allow lookup by field key within a sheet
        for c in self.columns.values():
            if c.sheet == sheet and c.field == column:
                return c
        raise KeyError(f"no column {column!r} in {sheet!r}")

    def get_column_by_name(self, column: str) -> _Column:
        return self.columns[column]

    def list_columns(self, sheet: str) -> list[_Column]:
        cols = [c for c in self.columns.values() if c.sheet == sheet]
        # Stored order = idx, insertion order as the tiebreak. sorted() is
        # stable and ``self.columns`` is insertion-ordered, which matches the
        # SQL lane's ``ORDER BY idx, creation, name`` as long as creation order
        # IS insertion order — it is on both real adapters (microsecond
        # timestamps), so ``name`` only ever breaks a tie that cannot happen.
        return sorted(cols, key=lambda c: c.idx)

    def get_node(self, node: str) -> _Node:
        return self.nodes[node]

    def list_nodes(self, sheet: str) -> list[_Node]:
        return [n for n in self.nodes.values() if n.sheet == sheet]

    def count_nodes(self, sheet: str) -> int:
        return sum(1 for n in self.nodes.values() if n.sheet == sheet)

    def ancestors_self(self, node: str) -> list[_Node]:
        n = self.nodes[node]
        anc = [
            m
            for m in self.nodes.values()
            if m.sheet == n.sheet and m.lft <= n.lft and m.rgt >= n.rgt
        ]
        anc.sort(key=lambda m: m.lft, reverse=True)  # nearest (deepest) first
        return anc

    def descendants(self, node: str) -> list[_Node]:
        n = self.nodes[node]
        return [
            m
            for m in self.nodes.values()
            if m.sheet == n.sheet and m.lft > n.lft and m.rgt < n.rgt
        ]

    def find_active_branch_grant(
        self, sheet: str, branch_root: str, scope: str = "structure"
    ) -> Optional[_Grant]:
        for g in self.grants.values():
            if (
                g.sheet == sheet
                and g.branch_root == branch_root
                and g.scope == scope
                and g.active
            ):
                return g
        return None

    def get_branch_grant(self, branch_grant: str) -> Optional[_Grant]:
        return self.grants.get(branch_grant)

    def get_value(self, node: str, column: str) -> Any:
        return self.values.get((node, column))

    # --- Repository protocol: mutators ---
    def create_node(self, sheet: str, parent: Optional[str], after: Optional[str] = None) -> str:
        name = self._id("node")
        self.nodes[name] = _Node(name=name, sheet=sheet, parent=parent)
        self._place_among_siblings(name, after if after else _APPEND)
        self._rebuild_nested_set(sheet)
        return name

    def _place_among_siblings(self, name: str, after: Any) -> None:
        """Renumber ``idx`` 0..n-1 for ``name``'s sibling group with ``name``
        right after ``after``. ``after=None`` puts it first; ``_APPEND`` (or an
        id that is not a sibling) puts it last."""
        node = self.nodes[name]
        siblings = sorted(
            (
                n
                for n in self.nodes.values()
                if n.sheet == node.sheet and n.parent == node.parent and n.name != name
            ),
            key=lambda n: n.idx,
        )
        names = [n.name for n in siblings]
        if after is None:
            pos = 0
        elif after is not _APPEND and after in names:
            pos = names.index(after) + 1
        else:
            pos = len(siblings)
        siblings.insert(pos, node)
        for i, n in enumerate(siblings):
            n.idx = i

    def set_value(
        self,
        sheet: str,
        node: str,
        column: str,
        value: Any,
        expected_version: Optional[int] = None,
    ) -> int:
        key = (node, column)
        current = self.versions.get(key, 0)
        if expected_version is not None and expected_version != current:
            raise StaleVersionError(
                f"stale version for {key!r}: expected {expected_version}, have {current}",
                current_version=current,
                current_value=self.values.get(key),
            )
        self.versions[key] = current + 1
        self.values[key] = value
        return self.versions[key]

    def move_node(
        self,
        node: str,
        new_parent: Optional[str],
        after: Optional[str] = None,
        expected_revision: Optional[Any] = None,
    ) -> None:
        n = self.nodes[node]
        n.parent = new_parent
        self._place_among_siblings(node, after)
        self._rebuild_nested_set(n.sheet)

    def delete_node(self, node: str, cascade: bool = True) -> list[str]:
        n = self.nodes[node]
        to_delete = [node]
        if cascade:
            to_delete += [d.name for d in self.descendants(node)]
        sheet = n.sheet
        for name in to_delete:
            self.nodes.pop(name, None)
            for key in [k for k in self.values if k[0] == name]:
                self.values.pop(key, None)
                self.versions.pop(key, None)
        self._rebuild_nested_set(sheet)
        return to_delete

    def create_sheet(
        self,
        actor,
        title: str,
        name: Optional[str] = None,
        label_column: Optional[str] = None,
    ) -> dict[str, Any]:
        """Self-service sheet bootstrap (createSheet capability). The CREATOR
        (``actor.user``) becomes ``structural_owner``; a default LABEL column owned
        by the creator is created so the sheet is immediately usable. A duplicate
        ``name`` raises (parity with the adapter's 409 conflict)."""
        sheet = name or self._id("sheet")
        if sheet in self.sheets:
            raise ValueError(f"sheet {sheet!r} already exists")
        self.sheets[sheet] = _Sheet(
            sheet, structural_owner=actor.user, settings={}, title=(title or "").strip() or (name or "")
        )
        label_text = (label_column or "").strip() if isinstance(label_column, str) else ""
        col = self._id("col")
        self.columns[col] = _Column(
            name=col,
            sheet=sheet,
            field="title",
            column_owner=actor.user,
            is_label=True,
            label=label_text or "Item",
            type="text",
            read_level="public",
        )
        return {"sheet": sheet}

    def create_column(self, sheet: str, spec: dict[str, Any]) -> str:
        name = self._id("col")
        self.columns[name] = _Column(
            name=name,
            sheet=sheet,
            field=spec["field"],
            column_owner=spec.get("column_owner", ""),
            editors=list(spec.get("editors") or []),
            is_label=spec.get("is_label", False),
            type=spec.get("type", "text"),
            options=spec.get("options"),
            read_level=spec.get("read_level", "public"),
            readers=list(spec.get("readers") or []),
            idx=self._next_idx(sheet, spec.get("after")),
        )
        return name

    def _next_idx(self, sheet: str, after: Optional[str]) -> int:
        """Position for a column about to be inserted (see the port docstring).

        Renumbers the sheet's existing columns 1..N in their CURRENT order
        first: seeded/legacy columns all share idx 0, and positioning off 0s
        would collapse their relative order. Then ``after`` (already resolved to
        an in-sheet column id by the handler) takes the slot after that column,
        shifting everything to its right; no ``after`` appends last."""
        ordered = self.list_columns(sheet)
        for i, c in enumerate(ordered, start=1):
            c.idx = i
        if not after:
            return len(ordered) + 1
        anchor = next((c for c in ordered if c.name == after), None)
        if anchor is None:
            # Defensive: the handler resolved this id against list_columns just
            # now. ValueError (not KeyError) so all three repositories agree the
            # anchor is a bad param — 400 — and none of them can turn it into a 404.
            raise ValueError(f"unknown column {after!r} in sheet {sheet!r} (addColumn.after)")
        for c in ordered:
            if c.idx > anchor.idx:
                c.idx += 1
        return anchor.idx + 1

    def reorder_columns(self, sheet: str, ordered_ids: list[str]) -> None:
        """Rewrite the sheet's stored order (see the port docstring).

        Same normalize-then-assign shape as ``_next_idx``: every column of the
        sheet gets a fresh sequential idx, so a sheet whose columns all still
        carry the field's default reorders correctly instead of collapsing."""
        ordered = self.list_columns(sheet)
        by_id = {c.name: c for c in ordered}
        named: list[_Column] = []
        seen: set[str] = set()
        for cid in ordered_ids:
            c = by_id.get(cid)
            # Defensive: the handler resolved these against list_columns just
            # now. ValueError (not KeyError) so all three repositories agree a
            # bad entry is a bad param — 400, never a 404.
            if c is None:
                raise ValueError(f"unknown column {cid!r} in sheet {sheet!r} (setColumnOrder.order)")
            if cid in seen:
                raise ValueError(f"duplicate column {cid!r} (setColumnOrder.order)")
            if c.is_label:
                raise ValueError(f"the label column {cid!r} is not reorderable (setColumnOrder.order)")
            seen.add(cid)
            named.append(c)
        labels = [c for c in ordered if c.is_label]
        tail = [c for c in ordered if not c.is_label and c.name not in seen]
        for i, c in enumerate(labels + named + tail, start=1):
            c.idx = i

    def update_column(self, sheet: str, column: str, patch: dict[str, Any]) -> None:
        c = self.get_column(sheet, column)
        for k, v in patch.items():
            # ``idx`` is the stored presentation order, owned by create_column's
            # positioning pass. BOTH real adapters drop it from a column patch
            # (their scalar allow-lists exclude it), so the oracle must too —
            # otherwise an ordering test could go green here and be a no-op in
            # production, on the exact field this feature depends on.
            if k != "idx" and hasattr(c, k):
                setattr(c, k, v)

    def delete_column(self, sheet: str, column: str) -> None:
        c = self.get_column(sheet, column)
        self.columns.pop(c.name, None)

    def create_branch_grant(
        self, sheet: str, branch_root: str, grantee: str, granted_by: str
    ) -> str:
        name = self._id("grant")
        self.grants[name] = _Grant(name, sheet, branch_root, grantee, granted_by)
        return name

    def deactivate_branch_grant(self, branch_grant: str) -> None:
        self.grants[branch_grant].active = False

    def set_column_authority(
        self,
        sheet: str,
        column: str,
        column_owner: Optional[str] = None,
        editors: Optional[list[str]] = None,
    ) -> None:
        c = self.get_column(sheet, column)
        if column_owner is not None:
            c.column_owner = column_owner
        if editors is not None:
            c.editors = list(editors)

    # --- change requests ---
    def create_change_request(self, data: dict[str, Any]) -> str:
        name = self._id("cr")
        self.change_requests[name] = {"name": name, **data}
        return name

    def get_change_request(self, change_request: str) -> dict[str, Any]:
        return self.change_requests[change_request]

    def update_change_request(self, change_request: str, patch: dict[str, Any]) -> None:
        self.change_requests[change_request].update(patch)

    # --- subscriptions / notifications / acks ---
    def create_subscription(self, data: dict[str, Any]) -> str:
        name = self._id("sub")
        self.subscriptions[name] = {"name": name, **data}
        return name

    def delete_subscription(self, subscription: str) -> None:
        self.subscriptions.pop(subscription, None)

    def get_subscription(self, subscription: str) -> dict[str, Any]:
        return self.subscriptions[subscription]

    def add_notification(self, name: str, recipient: str, **extra: Any) -> str:
        self.notifications[name] = {"name": name, "recipient": recipient, **extra}
        return name

    def create_notification(self, data: dict[str, Any]) -> str:
        name = self._id("notif")
        self.notifications[name] = {"name": name, **data}
        return name

    def get_notification(self, notification: str) -> dict[str, Any]:
        return self.notifications[notification]

    def create_acknowledgement(self, notification: str, user: str) -> str:
        name = self._id("ack")
        self.acknowledgements[name] = {
            "name": name,
            "notification": notification,
            "user": user,
        }
        return name

    # --- roles / role grants / role applications (Feature: role management) ---
    def get_role(self, role: str) -> Optional[_Role]:
        return self.roles.get(role)

    def list_active_role_grantees(self, role: str) -> list[str]:
        return sorted(
            g.grantee for g in self.role_grants.values() if g.role == role and g.active
        )

    def find_active_role_grant(self, role: str, grantee: str) -> Optional[_RoleGrant]:
        for g in self.role_grants.values():
            if g.role == role and g.grantee == grantee and g.active:
                return g
        return None

    def create_role_grant(
        self,
        role: str,
        grantee: str,
        granted_by: str,
        source: str = "admin-grant",
        granted_via: Optional[str] = None,
    ) -> str:
        name = self._id("rgrant")
        self.role_grants[name] = _RoleGrant(
            name=name, role=role, grantee=grantee, granted_by=granted_by,
            source=source, granted_via=granted_via,
        )
        return name

    def deactivate_role_grant(self, role_grant: str) -> None:
        self.role_grants[role_grant].active = False

    def create_role_application(self, data: dict[str, Any]) -> str:
        name = self._id("rapp")
        self.role_applications[name] = {"name": name, **data}
        return name

    def get_role_application(self, role_application: str) -> dict[str, Any]:
        return self.role_applications[role_application]

    def update_role_application(self, role_application: str, patch: dict[str, Any]) -> None:
        self.role_applications[role_application].update(patch)

    def find_open_role_application(self, role: str, requester: str) -> Optional[dict[str, Any]]:
        for app in self.role_applications.values():
            if app["role"] == role and app["requester"] == requester and app["status"] == "proposed":
                return app
        return None

    def list_admins(self) -> list[str]:
        return sorted(self.admins)

    # --- impersonation sessions (Area 1) ---
    def create_impersonation_session(
        self, real_user: str, impersonated_user: str, reason: Optional[str] = None
    ) -> str:
        # at most one active session per real_user: end any prior one first.
        self.end_impersonation(real_user)
        name = self._id("imp")
        self.impersonation_sessions[name] = {
            "name": name,
            "real_user": real_user,
            "impersonated_user": impersonated_user,
            "reason": reason,
            "active": True,
        }
        return name

    def get_active_impersonation(self, real_user: str) -> Optional[dict[str, Any]]:
        for s in self.impersonation_sessions.values():
            if s["real_user"] == real_user and s["active"]:
                return dict(s)
        return None

    def end_impersonation(self, real_user: str) -> None:
        for s in self.impersonation_sessions.values():
            if s["real_user"] == real_user and s["active"]:
                s["active"] = False

    # --- per-cell comments (Area 2, promoted to capabilities) ---
    def get_comment(self, comment: str) -> Optional[_Comment]:
        # Returns tombstones too (the executor authorizes delete/resolve against a
        # possibly-already-deleted row).
        return self.comments.get(comment)

    def create_comment(
        self,
        actor,
        sheet: str,
        node: str,
        column: str,
        body: str,
        parent_comment: Optional[str] = None,
        mentions: Optional[list[str]] = None,
    ) -> str:
        name = self._id("comment")
        # Derive thread_root the same way the controller does: the parent's root,
        # or the parent itself if the parent is a root; None for a root comment.
        thread_root = None
        if parent_comment:
            parent = self.comments.get(parent_comment)
            if parent is not None:
                thread_root = parent.thread_root or parent.name
        self.comments[name] = _Comment(
            name=name,
            sheet=sheet,
            node=node,
            column=column,
            author=actor.user,
            body=body,
            thread_root=thread_root,
            parent_comment=parent_comment or None,
            mentions=list(mentions or []),
            # FULL audit trace: the REAL principal + the effective identity when
            # posted under an "act as" overlay (both None for a normal action).
            real_user=getattr(actor, "real_user", None),
            impersonated_as=getattr(actor, "impersonated_as", None),
        )
        return name

    def set_comment_resolved(self, actor, comment: str, resolved: bool) -> str:
        doc = self.comments[comment]
        root_name = doc.thread_root or doc.name
        root = self.comments[root_name]
        if resolved:
            root.resolved = True
            root.resolved_by = actor.user
            root.resolved_at = "now"
        else:
            root.resolved = False
            root.resolved_by = None
            root.resolved_at = None
        return root.name

    def soft_delete_comment(self, actor, comment: str) -> None:
        doc = self.comments[comment]
        doc.deleted = True
        doc.deleted_by = actor.user
        doc.deleted_at = "now"

    def list_comments(self, sheet: str, node: str, column: str) -> list[_Comment]:
        """Non-capability read peer of the ``list_cell_comments`` shim: the thread
        for a cell, oldest-first, EXCLUDING soft-deleted tombstones."""
        rows = [
            c
            for c in self.comments.values()
            if c.sheet == sheet and c.node == node and c.column == column and not c.deleted
        ]
        return sorted(rows, key=lambda c: c.name)

    # --- process / SLA (Area 3) ---
    def upsert_process(self, data: dict[str, Any]) -> str:
        sheet = data["sheet"]
        # replace any existing process for the sheet (one process per sheet).
        existing = self.get_process(sheet)
        name = existing.name if existing else self._id("proc")
        enabled = existing.enabled if existing else False
        rules: list[_ProcessRule] = []
        for i, r in enumerate(data.get("rules") or []):
            # normalize the trigger SET: prefer trigger_columns, else the single
            # trigger_column alias. Keep trigger_column == the first entry.
            tcols = [c for c in (r.get("trigger_columns") or []) if c is not None]
            if not tcols and r.get("trigger_column"):
                tcols = [r["trigger_column"]]
            rules.append(
                _ProcessRule(
                    rule_key=r.get("rule_key") or f"r{i}",
                    idx=r.get("idx", i),
                    trigger_kind=r["trigger_kind"],
                    trigger_op=r.get("trigger_op", "created" if r["trigger_kind"] == "row" else "updated"),
                    expected_columns=list(r.get("expected_columns") or []),
                    trigger_columns=tcols,
                    trigger_join=r.get("trigger_join") or "any",
                    trigger_column=tcols[0] if tcols else None,
                    within_seconds=int(r.get("within_seconds") or 0),
                    notify_on_expect=r.get("notify_on_expect", True),
                    label=r.get("label"),
                )
            )
        self.processes[name] = _Process(
            name=name,
            sheet=sheet,
            title=data.get("title", ""),
            enabled=enabled,
            row_scope=data.get("row_scope", "root-children"),
            sla_breach_notify=data.get("sla_breach_notify", True),
            rules=rules,
        )
        return name

    def get_process_by_name(self, process: str) -> Optional[_Process]:
        """Resolve a run's ``process`` link back to its definition (the SLA
        sweep's ``sla_breach_notify`` gate uses this)."""
        return self.processes.get(process)

    def get_process(self, sheet: str) -> Optional[_Process]:
        for p in self.processes.values():
            if p.sheet == sheet:
                return p
        return None

    def set_process_enabled(self, process: str, enabled: bool) -> None:
        self.processes[process].enabled = enabled

    def list_in_scope_nodes(self, sheet: str, row_scope: str) -> list[str]:
        nodes = [n for n in self.nodes.values() if n.sheet == sheet]
        if row_scope == "all-nodes":
            return [n.name for n in nodes]
        # 'root-children' (default) + 'depth' (treated as root-children here):
        # direct children of a root (parent whose own parent is None).
        roots = {n.name for n in nodes if n.parent is None}
        return [n.name for n in nodes if n.parent in roots]

    def create_process_run(self, data: dict[str, Any]) -> str:
        name = self._id("run")
        self.process_runs[name] = {"name": name, **data}
        return name

    def get_process_run(self, process: str, node: str) -> Optional[dict[str, Any]]:
        for r in self.process_runs.values():
            if r["process"] == process and r["node"] == node:
                return r
        return None

    def update_process_run(self, run: str, patch: dict[str, Any]) -> None:
        self.process_runs[run].update(patch)

    def list_process_runs(
        self, sheet: str, status: Optional[str] = None
    ) -> list[dict[str, Any]]:
        out = [r for r in self.process_runs.values() if r["sheet"] == sheet]
        if status is not None:
            out = [r for r in out if r.get("status") == status]
        return out

    def list_active_runs_with_due(self, now: Any) -> list[dict[str, Any]]:
        out = []
        for r in self.process_runs.values():
            if r.get("status") != "active":
                continue
            for e in r.get("expectations") or []:
                if (
                    e.get("due_at") is not None
                    and e.get("satisfied_at") is None
                    and not e.get("breached")
                ):
                    out.append(r)
                    break
        return out


class RecordingEventSink:
    """An ``EventSink`` that captures emitted events in order, assigning a
    monotonic ``event_id``."""

    def __init__(self) -> None:
        self.events: list[TreeEvent] = []
        self._seq = itertools.count(1)

    def emit(self, event: TreeEvent) -> TreeEvent:
        from dataclasses import replace

        stored = replace(event, event_id=f"evt-{next(self._seq)}", timestamp="t")
        self.events.append(stored)
        return stored

    # convenience for assertions
    def types(self) -> list[str]:
        return [e.type for e in self.events]

    def last(self) -> TreeEvent:
        return self.events[-1]


class MockLLMProvider:
    """A scripted ``LLMProvider``. Construct with a list of turns; each call to
    ``complete`` returns the next one. A turn is
    ``{"content": str|None, "tool_calls": [...]}``."""

    def __init__(self, turns: list[dict[str, Any]]) -> None:
        self._turns = list(turns)
        self.calls: list[dict[str, Any]] = []

    def complete(self, messages, tools):
        self.calls.append({"messages": list(messages), "tools": tools})
        if not self._turns:
            return {"content": "done", "tool_calls": []}
        return self._turns.pop(0)
