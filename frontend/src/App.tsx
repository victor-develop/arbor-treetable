// The Arbor thin shell. Composes the snapshot-driven TreeTable, the schema
// editor, the import/export panel, and the agent sidebar over the capability
// client. Every mutating affordance funnels through useSheet.dispatch →
// executeAction (ARCHITECTURE §4.1(a)); the UI re-derives no ACL — affordances
// come from snapshot hints. Taste mirrors github.com/victor-develop/React-TreeTable-Demo.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api as defaultClient,
  type ArborClient,
  type CellComment,
  type ChangeRequestView,
  type NotificationView,
  type ProcessDef,
  type RoleApplicationView,
  type RoleGrantView,
  type RoleView,
  type Snapshot,
  type SnapshotColumn,
  type SnapshotNode,
  type UserRow,
} from "./api";
import { ActivityPanel } from "./components/ActivityPanel";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LoginScreen } from "./components/LoginScreen";
import { ImpersonationBar } from "./components/ImpersonationBar";
import { CommentDrawer, type CommentCell } from "./components/CommentDrawer";
import { SheetSettings } from "./components/SheetSettings";
import { useWhoami } from "./hooks/useWhoami";
import { ChangeRequestPanel } from "./components/ChangeRequestPanel";
import { GovernancePanel } from "./components/GovernancePanel";
import { RolesModal } from "./components/RolesModal";
import { AgentTokensModal } from "./components/AgentTokensModal";
import { BulkActionBar } from "./components/BulkActionBar";
import { DraftReviewBar } from "./components/DraftReviewBar";
import { DraftReviewModal, type DraftRow } from "./components/DraftReviewModal";
import { useSheet, cellKey } from "./hooks/useSheet";
import { useRealtime, type RealtimeKind } from "./hooks/useRealtime";
import { useCrSelection } from "./hooks/useCrSelection";
import { TreeTable } from "./components/TreeTable";
import { ColumnSettings } from "./components/ColumnConfig";
import { uniqueField } from "./lib/columns";
import { AgentSidebar } from "./components/AgentSidebar";
import { AccessPopover } from "./components/AccessPopover";
import { SidePanel, loadPanelState, savePanelState, type SidePanelTab } from "./components/SidePanel";
import { accessSummary } from "./lib/access";
import { ImportExport } from "./components/ImportExport";
import { SubscriptionControl, NotificationItem } from "./components/SubscriptionControl";
import { PresenceStack } from "./components/PresenceStack";
import {
  ColumnsIcon,
  DensityIcon,
  InboxIcon,
  LayoutIcon,
  PlusIcon,
  PullRequestIcon,
  ShieldIcon,
  SparklesIcon,
} from "./components/icons";
import { MoreMenu, type MoreMenuItem } from "./components/MoreMenu";
import { ToolbarPopover } from "./components/Popover";
import { sheetHeading } from "./lib/layout";
import { DelegationControl } from "./components/DelegationControl";
import { ViewMenu, reorderByDrag } from "./components/ViewMenu";
import { SavedViewsMenu } from "./components/SavedViewsMenu";
import { ViewModeToggle, type ViewMode } from "./components/ViewModeToggle";
import { decodeView, resolveColumnOrder } from "./lib/view";
import { applyProposedOverlay } from "./lib/overlay";

// Trigger a browser download of `text` as `filename` (the ImportExport component
// stays host-agnostic; the shell owns the actual file I/O).
function downloadJson(filename: string, text: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export type AppProps = {
  // sheet to load; the client fetches the snapshot. When `snapshot` is provided
  // directly (tests / SSR), it is used as the initial seed without a fetch.
  sheetName?: string;
  client?: ArborClient;
  snapshot?: Snapshot;
  // Which view mode to land in. "live" / "proposed" force that mode; "auto"
  // (what the app entry points pass) resolves from the viewer's ACL once the
  // snapshot arrives — edit rights on ANY column land in Live (they came to
  // work), pure readers land in Proposed. Defaults to "live" so tests (and the
  // seeded standalone shell) keep the editable view.
  initialViewMode?: ViewMode | "auto";
};

export default function App({ sheetName, client, snapshot, initialViewMode }: AppProps = {}): JSX.Element {
  // Back-compat seed path: a directly-supplied snapshot renders standalone.
  if (snapshot && !client && !sheetName) {
    return <SeededShell snapshot={snapshot} />;
  }
  // Idle path: with no sheet to load and no client, render a placeholder rather
  // than auto-connecting (keeps the no-args render side-effect-free).
  if (!sheetName && !client) {
    return (
      <main className="arbor-app">
        <h1>Arbor</h1>
        <p>Governed, API-first, agent-native tree tables.</p>
        <p data-testid="sheet-name">Sheet: (none)</p>
        <p>No snapshot loaded.</p>
      </main>
    );
  }
  return (
    <ConnectedShell
      client={client ?? defaultClient}
      sheetName={sheetName ?? "(none)"}
      initialViewMode={initialViewMode}
    />
  );
}

// The connected shell drives the live capability API through useSheet.
function ConnectedShell({
  client,
  sheetName,
  initialViewMode,
}: {
  client: ArborClient;
  sheetName: string;
  initialViewMode?: ViewMode | "auto";
}): JSX.Element {
  // Feature 2 — parse the shared ?v= token ONCE on mount (a malformed/oversize/
  // unknown-version token decodes to null → the default view). useSheet seeds its
  // view + collapsed set from this and thereafter owns the URL via replaceState.
  const [initialView] = useState(() => {
    if (typeof window === "undefined") return null;
    return decodeView(new URLSearchParams(window.location.search).get("v"));
  });
  const sheet = useSheet(client, sheetName, initialView);
  const snap = sheet.snapshot;

  // AUTH GATE (Feature: act-as). whoami is the ONE auth signal: while it resolves
  // we show a neutral splash; a Guest / unauthenticated session renders the
  // provider-agnostic <LoginScreen> INSTEAD of the sheet; an authenticated
  // session renders the app. In the dev SSO build whoami is authenticated, so
  // this is a passthrough; the public password build gets the gate. A client
  // without a whoami surface (test/mocked) fails CLOSED to authenticated=true
  // ONLY when it also lacks the surface — see useWhoami (it fails closed to
  // false), so mocked clients that DON'T exercise the gate must still render the
  // app: we treat "no whoami method" as an authenticated passthrough here.
  const whoami = useWhoami(client);
  const hasWhoami = typeof client.whoami === "function";

  // Change Request review inbox: the sheet's proposed CRs (single- and
  // multi-change), refreshed whenever the snapshot changes.
  const [crs, setCrs] = useState<ChangeRequestView[]>([]);
  const refreshCRs = useCallback(() => {
    if (!client.listChangeRequests) return;
    client
      .listChangeRequests(sheetName)
      .then(setCrs)
      .catch(() => setCrs([]));
  }, [client, sheetName]);
  // Presence: who else has this sheet open. Refetched on mount and on every
  // `presence` realtime signal (which also fires on each SSE (re)connect). The
  // sequence number drops a slow response that a newer one already overtook.
  const [viewers, setViewers] = useState<string[]>([]);
  const viewersSeq = useRef(0);
  const refreshViewers = useCallback(() => {
    if (!client.sheetViewers || sheetName === "(none)") return;
    const seq = ++viewersSeq.current;
    client
      .sheetViewers(sheetName)
      .then((list) => {
        if (seq === viewersSeq.current) setViewers(list);
      })
      .catch(() => {
        if (seq === viewersSeq.current) setViewers([]);
      });
  }, [client, sheetName]);
  useEffect(() => {
    setViewers([]);
    refreshViewers();
  }, [refreshViewers]);
  // Notification inbox: the viewer's in-app notifications for this sheet.
  const [notifications, setNotifications] = useState<NotificationView[]>([]);
  const refreshNotifications = useCallback(() => {
    if (!client.listNotifications) return;
    client
      .listNotifications(sheetName)
      .then(setNotifications)
      .catch(() => setNotifications([]));
  }, [client, sheetName]);
  // Activity / change-history feed: the ActivityPanel owns its own fetching /
  // keyset paging / filtering; the shell only bumps a refreshKey so the panel
  // re-fetches page 1 whenever the viewer (or anyone) mutates.
  // Role management (Feature: roles): the catalog (+ per-viewer flags), the
  // viewer-relevant applications (admin sees pending; everyone sees their own),
  // and — for admins — the active grants. All refreshed with the snapshot.
  const [roles, setRoles] = useState<RoleView[]>([]);
  const [roleApplications, setRoleApplications] = useState<RoleApplicationView[]>([]);
  const [roleGrants, setRoleGrants] = useState<RoleGrantView[]>([]);
  const isAdmin = snap?.viewer?.is_admin ?? false;
  const viewerUser = snap?.actor ?? "";
  const refreshRoles = useCallback(() => {
    if (client.listRoles) client.listRoles().then(setRoles).catch(() => setRoles([]));
    if (client.listRoleApplications) {
      // Admins triage the pending queue; everyone sees their own applications.
      const load = isAdmin
        ? client.listRoleApplications("proposed")
        : client.listRoleApplications(undefined, viewerUser);
      load.then(setRoleApplications).catch(() => setRoleApplications([]));
    }
    if (isAdmin && client.listRoleGrants) {
      client.listRoleGrants().then(setRoleGrants).catch(() => setRoleGrants([]));
    } else {
      setRoleGrants([]);
    }
  }, [client, isAdmin, viewerUser]);
  // A monotonically-bumped key handed to ActivityPanel: every time the snapshot
  // settles after a mutation (snap identity changes), bump it so the panel re-fetches
  // its page 1 — keeping the timeline in sync with the live tree without the shell
  // owning the activity fetch itself.
  const [activityRefreshKey, setActivityRefreshKey] = useState(0);
  useEffect(() => {
    if (snap) {
      refreshCRs();
      refreshNotifications();
      refreshRoles();
      setActivityRefreshKey((k) => k + 1);
    }
  }, [refreshCRs, refreshNotifications, refreshRoles, snap]);
  // Admin modal — Users tab (platform-admin console). The account list loads
  // lazily when the modal opens (optional-guarded: a client without the
  // standalone arbor.admin.* face just shows an empty tab). setUser / create /
  // update role funnel through the client then refresh the affected view(s).
  const [adminUsers, setAdminUsers] = useState<UserRow[]>([]);
  const refreshUsers = useCallback(() => {
    if (!client.listUsers) return;
    client
      .listUsers()
      .then(setAdminUsers)
      .catch(() => setAdminUsers([]));
  }, [client]);
  // Every role mutation funnels through dispatch then refreshes the role views
  // (and the snapshot, since a grant can change the viewer's ACL affordances).
  const roleOp = (action: string, params: Record<string, unknown>) => {
    void sheet.dispatch(action, params).then((o) => {
      if (!o.error) {
        refreshRoles();
        void sheet.refetch();
      }
    });
  };
  const decideCR = (action: string, name: string) => {
    void sheet.dispatch(action, { change_request: name }).then(() => {
      void sheet.refetch();
      refreshCRs();
    });
  };
  const acknowledge = (notification: string) => {
    void sheet.dispatch("acknowledge", { notification }).then(() => refreshNotifications());
  };

  // Bulk CR triage (SPEC P2). Selection is authority-scoped by the hook (only
  // CRs with viewer_is_approver can enter the set). `processingIds` marks rows
  // mid-flight so the panel can render data-processing on them.
  const crSelection = useCrSelection(crs);
  const [processingIds, setProcessingIds] = useState<string[]>([]);
  // Per-CR bulk dispatch: ONE approveChange/rejectChange per id (independent
  // calls — the same capability the per-row buttons use). dispatch RESOLVES even
  // on a server-level error (it returns the failed Outcome), so we re-throw when
  // the outcome carries `.error`; that is how BulkActionBar's loop counts this id
  // as a failure (vs. a thrown network error, which already rejects).
  const decideBulk = useCallback(
    async (action: string, params: Record<string, unknown>) => {
      const outcome = await sheet.dispatch(action, params);
      if (outcome.error) throw new Error(outcome.error);
      return outcome;
    },
    [sheet],
  );
  const bulkApprove = useCallback(
    (name: string) => decideBulk("approveChange", { change_request: name }),
    [decideBulk],
  );
  const bulkReject = useCallback(
    (name: string, reason?: string) =>
      decideBulk("rejectChange", {
        change_request: name,
        ...(reason ? { comment: reason } : {}),
      }),
    [decideBulk],
  );
  // After a bulk run settles: refetch the snapshot + refresh the CR list so
  // applied CRs leave the queue, and clear the selection (the hook also prunes
  // stale ids, but clearing keeps the bar from lingering).
  const onBulkComplete = useCallback(() => {
    void sheet.refetch();
    refreshCRs();
    crSelection.clear();
  }, [sheet, refreshCRs, crSelection]);

  // A cell is "pending" if the local session just filed a suggestion for it
  // (optimistic, pre-refetch) OR the authoritative snapshot carries an open CR
  // targeting it. The snapshot source is what makes the marker SURVIVE refresh
  // and show for OTHER viewers (e.g. Dev B), not only the suggester's session.
  const pendingCell = useMemo(
    () => (node: string, column: string): boolean => {
      if (sheet.pending.some((p) => p.key === cellKey(node, column))) return true;
      const n = sheet.snapshot?.nodes.find((x) => x.name === node);
      return !!n?.pending?.[column]?.length;
    },
    [sheet.pending, sheet.snapshot],
  );
  // Tooltip for the pending marker: "N pending · <requester> → <value>".
  const pendingTitle = useMemo(
    () => (node: string, column: string): string | undefined => {
      const marks = sheet.snapshot?.nodes.find((x) => x.name === node)?.pending?.[column];
      if (marks && marks.length) {
        const fmt = (m: { requester?: string; value?: unknown }) => {
          const who = m.requester ?? "someone";
          const v = m.value;
          const val = v === undefined || v === null || v === "" ? "(empty)" : String(v);
          return `${who} → ${val}`;
        };
        const noun = marks.length === 1 ? "suggestion" : "suggestions";
        const head = marks.slice(0, 3).map(fmt).join("; ");
        const more = marks.length > 3 ? ` +${marks.length - 3} more` : "";
        return `${marks.length} pending ${noun} · ${head}${more}`;
      }
      return sheet.pending.some((p) => p.key === cellKey(node, column))
        ? "Suggestion pending"
        : undefined;
    },
    [sheet.snapshot, sheet.pending],
  );
  // How many open suggestions target this cell (for the count badge). Server
  // marks are authoritative; fall back to 1 for a just-filed local suggestion.
  const pendingCount = useMemo(
    () => (node: string, column: string): number => {
      const n = sheet.snapshot?.nodes.find((x) => x.name === node)?.pending?.[column]?.length;
      if (n) return n;
      return sheet.pending.some((p) => p.key === cellKey(node, column)) ? 1 : 0;
    },
    [sheet.snapshot, sheet.pending],
  );
  const isPendingMove = useMemo(
    () => (node: string) => sheet.pending.some((p) => p.key === `move:${node}`),
    [sheet.pending],
  );

  // Decision 1A — branch the cell commit on the snapshot's per-column ACL hint
  // (never re-deriving ACL): an OWNER (can_edit === true) commits directly via the
  // existing updateCell dispatch (real-time, unchanged); a NON-OWNER (can_edit ===
  // false) writes to the server-persisted draft box instead — the value shows
  // locally immediately and is staged for ONE multi-change CR via the review bar.
  // No more instant "Suggestion sent" toast + revert + dot on a single edit.
  const commitCell = (node: SnapshotNode, column: SnapshotColumn, value: unknown) => {
    if (column.can_edit) {
      void sheet.dispatch(
        "updateCell",
        { sheet: sheetName, node: node.name, column: column.name, value },
        { optimisticKey: cellKey(node.name, column.name), optimisticValue: value },
      );
    } else {
      void sheet.commitDraft(node.name, column.name, value);
    }
  };
  // Draft flow — the per-cell "has an unsubmitted draft" predicate handed down to
  // rows/cells for the "unsaved draft" treatment.
  const draftCell = useCallback(
    (node: string, column: string): boolean => sheet.draftKey(node, column),
    [sheet],
  );

  // Schema editor: which data column (if any) the viewer is configuring. The
  // ColumnSettings surface (configure / delete / reassign ownership) was built +
  // tested but never mounted; the header gear opens it here.
  const [editingColumn, setEditingColumn] = useState<SnapshotColumn | null>(null);
  // Row density for long-text cells (line-clamp): compact/comfortable/expand —
  // the pro "row height" control. Drives data-density on the tree card.
  const [density, setDensity] = useState<"compact" | "comfortable" | "expand">("comfortable");
  // Live | Proposed view mode. "live" is today's editable view (default,
  // untouched); "proposed" is a READ-ONLY preview overlaying every pending
  // proposed change (cell suggestions + open move CRs) so the user SEES the
  // hypothetical state instead of only red dots. The overlay is a pure lib.
  const [viewMode, setViewMode] = useState<ViewMode>(
    initialViewMode === "auto" ? "proposed" : (initialViewMode ?? "live"),
  );
  // "auto" resolves ONCE from the first snapshot: any can_edit column → Live.
  // The pre-resolution state is Proposed, which is invisible in practice (the
  // grid doesn't render until that same snapshot arrives). A later refetch
  // never re-resolves, and a manual toggle is never overridden.
  const viewModeResolved = useRef(initialViewMode !== "auto");
  useEffect(() => {
    if (viewModeResolved.current || !snap) return;
    viewModeResolved.current = true;
    setViewMode(snap.columns.some((c) => c.can_edit) ? "live" : "proposed");
  }, [snap]);
  const changeViewMode = useCallback((m: ViewMode) => {
    viewModeResolved.current = true;
    setViewMode(m);
  }, []);
  // The proposed overlay (pure, cheap) — always computed so the toggle can show
  // how many changes Proposed would apply; only rendered while previewing.
  const pendingOverlay = useMemo(() => applyProposedOverlay(sheet.nodes, crs), [sheet.nodes, crs]);
  const pendingChanges = pendingOverlay.proposedCells.size + pendingOverlay.movedNodes.size;
  const overlay = viewMode === "proposed" ? pendingOverlay : null;
  const proposedCell = useCallback(
    (node: string, column: string): boolean => !!overlay?.proposedCells.has(cellKey(node, column)),
    [overlay],
  );
  const movedNode = useCallback(
    (node: string): boolean => !!overlay?.movedNodes.has(node),
    [overlay],
  );
  const preview = viewMode === "proposed";
  // Inline label edit (the per-row edit-pencil): which node's label cell to open
  // and a monotonic signal bumped on each click so even re-clicking the SAME row
  // re-opens its editor. TreeTable hands the signal to the matching row's label
  // Cell, which enters edit mode + focuses.
  const [editingNode, setEditingNode] = useState<string | null>(null);
  const [editSignal, setEditSignal] = useState(0);
  const startEditNode = useCallback((node: SnapshotNode) => {
    setEditingNode(node.name);
    setEditSignal((s) => s + 1);
  }, []);
  // Global Roles admin modal (admin-only, header-launched). Open/close lives here
  // so the header button toggles it and the modal renders only when open.
  const [rolesOpen, setRolesOpen] = useState(false);
  // Agent Tokens modal (Feature: agent tokens) — NOT admin-gated: a token is
  // minted for the viewer's own identity, so every authenticated user gets the
  // button. Same header-launched, mounted-only-when-open shape as rolesOpen.
  const [agentTokensOpen, setAgentTokensOpen] = useState(false);
  // App bar / toolbar popovers: at most one open at a time.
  const [openPopover, setOpenPopover] = useState<"view" | "saved" | "more" | "access" | null>(null);
  const [dataOpen, setDataOpen] = useState(false);
  const [actAsOpen, setActAsOpen] = useState(false);
  // The right-side panel (Requests / Activity / Agent / Comments). Open state and
  // tab are remembered for the browser session.
  const [panel, setPanel] = useState(loadPanelState);
  useEffect(() => savePanelState(panel.open, panel.tab), [panel]);
  const openPanel = useCallback((tab: SidePanelTab) => setPanel({ open: true, tab }), []);
  const togglePanel = useCallback(
    (tab: SidePanelTab) => setPanel((p) => (p.open && p.tab === tab ? { ...p, open: false } : { open: true, tab })),
    [],
  );
  // A CR to scroll to + highlight in the Requests tab (a cell's pending dot or an
  // agent CR chip); the signal re-fires the jump even for the same CR.
  const [focusedCr, setFocusedCr] = useState<string | null>(null);
  const [crFocusSignal, setCrFocusSignal] = useState(0);
  const focusCr = useCallback(
    (name: string | null) => {
      setFocusedCr(name);
      setCrFocusSignal((n) => n + 1);
      openPanel("requests");
    },
    [openPanel],
  );

  const banner = sheet.banner;
  const setBanner = sheet.setBanner;
  useEffect(() => {
    if (!banner) return;
    const ms = banner.kind === "saved" ? 2500 : banner.kind === "suggested" ? 6000 : 0;
    if (!ms) return;
    const t = setTimeout(() => setBanner((cur) => (cur === banner ? null : cur)), ms);
    return () => clearTimeout(t);
  }, [banner, setBanner]);
  // Ghost-column quick add (entry: hover "+" on ANY column header): the submit
  // derives the field key and lets the server default type/owner. `after` is
  // the column the new one goes immediately to the right of — a STORED position
  // everyone reads back, so it goes to the server rather than into view state;
  // null appends (the label-column "+" on a sheet with no data columns).
  const quickAddColumn = (label: string, after: string | null) => {
    const field = uniqueField((snap?.columns ?? []).map((c) => c.field), label);
    const params: Record<string, unknown> = { sheet: sheetName, field, label, type: "text" };
    if (after) params.after = after;
    void sheet.dispatch("addColumn", params).then((o) => {
      // Mirror columnOp: executed re-renders the schema; a governed downgrade
      // files a CR (refresh the inbox); both surface in Activity.
      if (o.kind === "executed") void sheet.refetch();
      refreshCRs();
      setActivityRefreshKey((k) => k + 1);
    });
  };
  // Drag a column header → reorder MY VIEW only. Presentation state: it emits a
  // new SheetView (mirrored into ?v=) and dispatches NOTHING. `sheet.columns` is
  // the already-resolved left-to-right render order, so reorderByDrag — the one
  // reorder algorithm, shared with the View menu — operates on exactly what the
  // user sees. Hidden columns keep their place in `view.order`; only the visible
  // slice is dragged, so the two never fight.
  const reorderColumnsInView = (from: string, to: string) => {
    const visible = sheet.columns.filter((c) => !c.is_label).map((c) => c.name);
    const dragged = reorderByDrag(visible, from, to);
    // Fold the (possibly hidden) columns the drag never saw back in: walk the
    // complete order and hand every visible slot to the dragged sequence, so a
    // hidden column keeps its place instead of being shuffled by a drag that
    // could not even see it.
    //
    // The positional walk is safe because `visible` is always a SUBSEQUENCE of
    // `complete`: both put `view.order` ∩ (visible | present) first and the
    // remainder in snapshot order, and visible ⊆ present. So `complete` holds
    // exactly `dragged.length` visible slots and `k` never runs off the end.
    // The invariant spans resolveColumns AND resolveColumnOrder, so it is pinned
    // by a test of its own (lib/view.test.ts) rather than left to inspection.
    const complete = resolveColumnOrder(snap?.columns ?? [], sheet.view);
    const visibleSet = new Set(visible);
    let k = 0;
    const next = complete.map((name) => (visibleSet.has(name) ? dragged[k++] : name));
    sheet.setView({ ...sheet.view, order: next });
  };
  // "Save order for everyone": promote the viewer's arrangement to the SHARED
  // stored order (the one the API and external agents read). The View menu hands
  // us the complete resolved order; this is the ONLY place a column order is
  // written, and it is governed like any other write.
  const saveSharedColumnOrder = (order: string[]) => {
    void sheet.dispatch("setColumnOrder", { sheet: sheetName, order }).then((o) => {
      if (o.kind === "executed") {
        // The shared order now IS this arrangement, so DROP the local override:
        // leaving a stale one behind would silently mask a later reorder by
        // someone else (the view would keep pinning the columns we just saved).
        // Updater form on purpose: the round-trip is async, so a hide/resize the
        // user made meanwhile must not be clobbered by a stale captured view.
        sheet.setView((v) => ({ ...v, order: [] }));
        void sheet.refetch();
      }
      // suggested → keep the override, so the user goes on seeing their own
      // arrangement while the CR is pending; App's banner already says who it
      // went to (no new banner semantics here).
      refreshCRs();
      setActivityRefreshKey((k) => k + 1);
    });
  };
  // Load the account list only when the Admin modal actually opens (admin-only
  // surface; a client without listUsers is a no-op and the Users tab stays empty).
  useEffect(() => {
    if (rolesOpen && isAdmin) refreshUsers();
  }, [rolesOpen, isAdmin, refreshUsers]);
  // Comments (Feature: comments). The open cell {node,column,label} | null and the
  // loaded thread. The drawer sits below the agent popup (z 40 vs 60) and is inert
  // in Proposed preview (readOnly). Opening loads the cell's thread; every write
  // reloads the thread + refetches the sheet (for the per-cell summary glyph).
  const [commentCell, setCommentCell] = useState<CommentCell | null>(null);
  const [commentThread, setCommentThread] = useState<CellComment[]>([]);
  // Unified Sheet Settings modal (consolidates the former Process modal, Webhooks
  // modal, per-column gear, and toolbar Add-column into ONE tabbed surface). Gated
  // on the structural-owner/admin viewer hint; its Columns tab is always available.
  // `settingsTab` seeds which tab opens (defaults to Columns).
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<import("./components/SheetSettings").SheetSettingsTab>(
    "columns",
  );
  const [processDef, setProcessDef] = useState<ProcessDef | null>(null);

  // Process Dashboard BADGE (WS-B2). The Dashboard nav link carries a live
  // pending / breached count aggregated off the edge dashboard — replacing the
  // old per-row current-stage wording. We fetch the aggregate (self-scoped,
  // server-redacted) whenever the snapshot changes; a sheet with no process
  // yields zero edges -> no badge. Breached is emphasized when > 0.
  const [processBadge, setProcessBadge] = useState<{ pending: number; breached: number } | null>(
    null,
  );
  useEffect(() => {
    const fetchDashboard = client.processDashboard;
    if (!fetchDashboard) {
      setProcessBadge(null);
      return;
    }
    let live = true;
    Promise.resolve()
      .then(() => fetchDashboard(sheetName))
      .then((d) => {
        if (!live || !d) return;
        const pending = d.edges.reduce((n, e) => n + e.pending_count, 0);
        const breached = d.edges.reduce((n, e) => n + e.breached_count, 0);
        setProcessBadge({ pending, breached });
      })
      .catch(() => {
        if (live) setProcessBadge(null);
      });
    return () => {
      live = false;
    };
    // Re-aggregate whenever the authoritative snapshot changes (a value edit can
    // open/satisfy an expectation) — snap identity is the mutation signal here.
  }, [client, sheetName, snap]);
  // Draft flow — whether the Draft Review modal is open (the bar opens it).
  const [draftReviewOpen, setDraftReviewOpen] = useState(false);

  // Draft flow — resolve each staged DraftView into a presentation DraftRow: the
  // column LABEL, node LABEL, the OLD (authoritative snapshot) value, and the
  // resolved approver (the target column's column_owner). The modal then groups
  // by approver and renders the old → new diff.
  const draftRows: DraftRow[] = useMemo(() => {
    if (!snap) return [];
    return sheet.draftList.map((d) => {
      const col = snap.columns.find((c) => c.name === d.column);
      const node = snap.nodes.find((n) => n.name === d.node);
      const lbl = node?.label;
      const nodeLabel = (Array.isArray(lbl) ? lbl.join(", ") : lbl) || d.node;
      return {
        key: d.key,
        node: d.node,
        column: d.column,
        columnLabel: col?.label ?? d.column,
        nodeLabel,
        // The authoritative snapshot value (NOT the draft-overlaid one).
        oldValue: node?.values?.[d.column],
        newValue: d.value,
        approver: col?.column_owner ?? "approver",
      };
    });
  }, [snap, sheet.draftList]);

  // Draft flow — submit the whole draft box as ONE multi-change CR, then close the
  // modal and refresh the CR inbox / activity so the new suggestion shows up.
  const submitDrafts = useCallback(() => {
    void sheet.submitDrafts().then((o) => {
      if (!o.error) {
        setDraftReviewOpen(false);
        refreshCRs();
        setActivityRefreshKey((k) => k + 1);
      }
    });
  }, [sheet, refreshCRs]);

  // Draft flow — nav-away guard: warn before leaving while drafts are unsubmitted
  // (they're persisted server-side, but the user almost certainly meant to submit
  // them). Active only while draftCount > 0; the modern API needs preventDefault +
  // a returnValue assignment for the browser to show its confirm.
  useEffect(() => {
    if (sheet.draftCount === 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [sheet.draftCount]);
  // IMPERSONATION (Feature: act-as). begin/end funnel through the client's
  // governed capabilities; on success re-run BOTH whoami (the banner + gate) and
  // the sheet (all affordances re-derive off the new effective identity).
  const beginImpersonation = useCallback(
    (user: string, reason?: string) => {
      if (!client.beginImpersonation) return;
      void client.beginImpersonation(user, reason).then((o) => {
        if (!o.error) {
          void whoami.refetch();
          void sheet.refetch();
        }
      });
    },
    [client, whoami, sheet],
  );
  const endImpersonation = useCallback(() => {
    if (!client.endImpersonation) return;
    void client.endImpersonation().then((o) => {
      if (!o.error) {
        void whoami.refetch();
        void sheet.refetch();
      }
    });
  }, [client, whoami, sheet]);

  // COMMENTS (Feature: comments). Load a cell's thread when the drawer opens; wire
  // each write to reload the thread + refetch the sheet (so the cell glyph's
  // summary updates). The drawer is inert (readOnly) in Proposed preview.
  const loadCommentThread = useCallback(
    (node: string, column: string) => {
      if (!client.listCellComments) {
        setCommentThread([]);
        return;
      }
      void client
        .listCellComments(sheetName, node, column)
        .then(setCommentThread)
        .catch(() => setCommentThread([]));
    },
    [client, sheetName],
  );
  const openComments = useCallback(
    (node: string, column: string) => {
      const col = snap?.columns.find((c) => c.name === column);
      const n = snap?.nodes.find((x) => x.name === node);
      const lbl = n?.label;
      const nodeLabel = (Array.isArray(lbl) ? lbl.join(", ") : lbl) || undefined;
      setCommentCell({ node, column, label: col?.label ?? column, nodeLabel });
      setCommentThread([]);
      loadCommentThread(node, column);
      openPanel("comments");
    },
    [snap, loadCommentThread, openPanel],
  );
  // Realtime (SSE): a signal is a dirty marker, so answer it with the same
  // refetches a local write would do — the snapshot for the cell glyphs, and
  // the open thread if the drawer is showing one. Nothing is trusted from the
  // wire, so a stale or duplicated signal costs one wasted fetch at worst.
  const onRealtimeSignal = useCallback(
    (kind: RealtimeKind) => {
      // Every branch answers with a REFETCH, never with pushed data — the
      // signal is a dirty marker, so the read endpoints' ACL filtering stays
      // the only thing that decides what this viewer may see.
      //
      // `remote: true` matters on the snapshot: this refetch is driven by
      // someone else's clock, so it must not clear the local optimistic and
      // pending state a concurrent local write is still relying on (see
      // useSheet.refetch).
      if (kind === "comments" || kind === "sheet") {
        void sheet.refetch({ remote: true });
      }
      if (kind === "comments" && commentCell) {
        loadCommentThread(commentCell.node, commentCell.column);
      }
      if (kind === "crs") {
        refreshCRs();
      }
      if (kind === "presence") {
        refreshViewers();
      }
      // Only these two add a row to the change history: the comment
      // capabilities declare emits=() and the activity feed reads Tree Events
      // only, so refreshing it on a comment marker is a guaranteed no-op fetch.
      if (kind === "sheet" || kind === "crs") {
        setActivityRefreshKey((k) => k + 1);
      }
    },
    [sheet, commentCell, loadCommentThread, refreshCRs, refreshViewers],
  );
  // The idle shell mounts ConnectedShell with the "(none)" placeholder; that is
  // not a sheet, and subscribing to it would be a guaranteed 404 per mount.
  useRealtime(sheetName === "(none)" ? null : sheetName, onRealtimeSignal);

  const closeComments = useCallback(() => {
    setCommentCell(null);
    setCommentThread([]);
  }, []);
  const closePanel = useCallback(() => {
    setPanel((p) => ({ ...p, open: false }));
    closeComments();
  }, [closeComments]);
  // Escape closes the panel unless something else claims it first: a cell
  // editor or select dropdown (they preventDefault), a toolbar popover, a modal,
  // or a text field outside the panel. Inside the panel its own handler runs.
  useEffect(() => {
    if (!panel.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || openPopover) return;
      if (document.querySelector(".arbor-modal-backdrop")) return;
      const el = document.activeElement;
      if (el instanceof HTMLElement && el.closest(".arbor-side-panel")) return;
      if (el instanceof HTMLElement && el.matches("input, textarea, select, [contenteditable]")) return;
      closePanel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panel.open, closePanel, openPopover]);
  const openPending = useCallback(
    (node: string, column: string) => {
      const marks = snap?.nodes.find((x) => x.name === node)?.pending?.[column] ?? [];
      focusCr(marks.find((m) => m.change_request)?.change_request ?? null);
    },
    [snap, focusCr],
  );
  // Every comment write reloads the current cell's thread AND refetches the sheet
  // (the per-cell comment summary is snapshot-sourced). Guarded on commentCell so
  // a write never fires against a closed drawer.
  const afterCommentWrite = useCallback(() => {
    if (commentCell) loadCommentThread(commentCell.node, commentCell.column);
    void sheet.refetch();
  }, [commentCell, loadCommentThread, sheet]);
  const postComment = useCallback(
    (body: string, parent?: string) => {
      if (!commentCell || !client.addCellComment) return;
      void client
        .addCellComment(sheetName, commentCell.node, commentCell.column, body, {
          ...(parent ? { parent_comment: parent } : {}),
        })
        .then(afterCommentWrite);
    },
    [client, sheetName, commentCell, afterCommentWrite],
  );
  const resolveComment = useCallback(
    (comment: string) => {
      if (!client.resolveCellComment) return;
      void client.resolveCellComment(comment).then(afterCommentWrite);
    },
    [client, afterCommentWrite],
  );
  const reopenComment = useCallback(
    (comment: string) => {
      if (!client.reopenCellComment) return;
      void client.reopenCellComment(comment).then(afterCommentWrite);
    },
    [client, afterCommentWrite],
  );
  const deleteComment = useCallback(
    (comment: string) => {
      if (!client.deleteCellComment) return;
      void client.deleteCellComment(comment).then(afterCommentWrite);
    },
    [client, afterCommentWrite],
  );

  // PROCESS CONFIG (Feature: process). Seed the editor from getProcess(sheet) when
  // the modal opens; each write funnels through the client's governed capability
  // then re-seeds the definition (+ closes on a define, which may auto-route to a
  // CR). Gate the entry on the structural-owner/admin viewer hint.
  const loadProcess = useCallback(() => {
    if (!client.getProcess) {
      setProcessDef(null);
      return;
    }
    void client
      .getProcess(sheetName)
      .then(setProcessDef)
      .catch(() => setProcessDef(null));
  }, [client, sheetName]);
  // Open the unified Sheet Settings modal. The Process tab still seeds its editor
  // from getProcess(sheet) (the canvas hydrates from the full ProcessDef, incl.
  // title); SheetSettings' own getSheetDefinition read seeds the Columns list.
  const openSettings = useCallback(() => {
    setProcessDef(null);
    loadProcess();
    setSettingsTab("columns");
    setSettingsOpen(true);
  }, [loadProcess]);
  const defineProcessOp = useCallback(
    (
      rules: import("./api").ProcessRuleInput[],
      opts?: { title?: string; row_scope?: string },
    ) => {
      if (!client.defineProcess) return;
      void client.defineProcess(sheetName, rules, opts).then((o) => {
        if (!o.error) {
          loadProcess();
          void sheet.refetch();
          refreshCRs();
        }
      });
    },
    [client, sheetName, loadProcess, sheet, refreshCRs],
  );
  const enableProcessOp = useCallback(() => {
    if (!client.enableProcess) return;
    void client.enableProcess(sheetName).then((o) => {
      if (!o.error) {
        loadProcess();
        void sheet.refetch();
      }
    });
  }, [client, sheetName, loadProcess, sheet]);
  const disableProcessOp = useCallback(() => {
    if (!client.disableProcess) return;
    void client.disableProcess(sheetName).then((o) => {
      if (!o.error) {
        loadProcess();
        void sheet.refetch();
      }
    });
  }, [client, sheetName, loadProcess, sheet]);

  // Structural-owner / admin gate for the Process entry (SPEC: structural-owner
  // gated; admin bypass). We NEVER re-derive ACL — this is a snapshot viewer hint
  // (can_add_column mirrors the structural-owner gate the way ProcessConfigPanel
  // documents) OR the is_admin hint.
  const canConfigProcess =
    (snap?.actor != null && snap.actor === snap.sheet.structural_owner) || isAdmin;

  const columnOp = (action: string, params: Record<string, unknown>) => {
    // updateColumn/deleteColumn/grantColumn funnel through dispatch like every
    // other mutation. An executed op refetches (label/width/ownership/removal
    // change the snapshot); a suggested op files a CR, so refresh the inbox too.
    void sheet.dispatch(action, params).then((o) => {
      if (o.kind === "executed") void sheet.refetch();
      refreshCRs();
    });
    setEditingColumn(null);
  };

  // Branch delegation (delegateBranch / revokeDelegation). Both are structural
  // control capabilities executed directly; on success refetch so the snapshot's
  // branch_grants + structural affordances reflect the new delegation.
  const delegate = (params: Record<string, unknown>) => {
    void sheet.dispatch("delegateBranch", params).then(() => void sheet.refetch());
  };
  const revoke = (params: Record<string, unknown>) => {
    void sheet.dispatch("revokeDelegation", params).then(() => void sheet.refetch());
  };

  const del = (node: SnapshotNode) => {
    // deleteNode funnels through dispatch like every mutation. Executed → refetch
    // (the subtree is gone); suggested → a CR is filed, so refresh the inbox.
    void sheet.dispatch("deleteNode", { sheet: sheetName, node: node.name }).then((o) => {
      if (o.kind === "executed") void sheet.refetch();
      refreshCRs();
    });
  };

  // addNode funnels through dispatch like every mutation. The executor decides
  // direct-vs-CR by ACL — we DON'T gate the button on ownership (a non-owner's
  // click just files a CR, same as Suggest column). On an executed add, refetch
  // so the new (label-less) node appears for inline naming; on a suggested add a
  // CR is filed. Either way refresh activity + the CR inbox so the result shows.
  const addNode = (parent: string | null) => {
    void sheet.dispatch("addNode", { sheet: sheetName, parent }).then((o) => {
      if (o.kind === "executed") void sheet.refetch();
      setActivityRefreshKey((k) => k + 1);
      refreshCRs();
    });
  };

  const move = (params: { node: string; new_parent: string | null; after: string | null }) => {
    // A structural move has no optimistic cell value to keep, so on an executed
    // move refetch to re-render the new tree shape (depth/sibling order). A
    // suggested move leaves the tree as-is (the change awaits approval).
    void sheet
      .dispatch("moveNode", { sheet: sheetName, ...params }, { optimisticKey: `move:${params.node}` })
      .then((o) => {
        if (o.kind === "executed") void sheet.refetch();
      });
  };

  // Pre-build the three governance tab bodies as slots. GovernancePanel mounts
  // ONLY the active one, but the content is unchanged from the old stacked
  // sections — every existing testid (cr-inbox, notification-inbox,
  // delegation-control, and their children) still renders, just inside a tab.
  const crLabels = useMemo(() => {
    const nodes = new Map((snap?.nodes ?? []).map((n) => [n.name, n.label]));
    const cols = new Map((snap?.columns ?? []).map((c) => [c.name, c.label]));
    return {
      node: (id: string) => {
        const l = nodes.get(id);
        return (Array.isArray(l) ? l.join(", ") : l) || undefined;
      },
      column: (id: string) => cols.get(id),
    };
  }, [snap]);
  const crSlot = snap ? (
    <div className="arbor-cr-zone">
      {/* "Select all I can approve" is a PANEL HEADER control (SPEC P2), so it
          lives ABOVE the cr-inbox list, not inside it — keeping the inbox's
          [data-testid^="cr-select-"] surface to exactly the per-row checkboxes.
          Toggles ONLY the actionable subset, so the selection set can never hold
          a CR the viewer cannot decide. Hidden when nothing is actionable. */}
      {crs.length > 0 && crSelection.actionableIds.length > 0 && (
        <label className="arbor-cr-select-all">
          <input
            type="checkbox"
            data-testid="cr-select-all"
            aria-label="Select all I can approve"
            checked={crSelection.allActionableSelected}
            disabled={processingIds.length > 0}
            onChange={() => crSelection.toggleAll()}
          />
          <span>Select all I can approve</span>
        </label>
      )}
      {crs.length > 0 && (
        // Count + scroll affordance: the list scrolls inside a capped region so a
        // queue of 30-50 CRs stays bounded instead of an endless page scroll.
        <div className="arbor-cr-inbox-head" data-testid="cr-inbox-count">
          {crs.length} open · {crSelection.actionableIds.length} you can approve
        </div>
      )}
      <section className="arbor-cr-inbox" data-testid="cr-inbox" data-count={crs.length}>
        {crs.length === 0 ? (
          <p data-testid="cr-inbox-empty">No open change requests.</p>
        ) : (
          crs.map((cr) => (
            <ChangeRequestPanel
              key={cr.name}
              cr={cr}
              viewer={snap.actor ?? ""}
              onApprove={(n) => decideCR("approveChange", n)}
              onReject={(n) => decideCR("rejectChange", n)}
              onWithdraw={(n) => decideCR("withdrawChange", n)}
              selectable={cr.viewer_is_approver === true}
              selected={crSelection.isSelected(cr.name)}
              onToggleSelect={(n) => crSelection.toggle(n)}
              processing={processingIds.includes(cr.name)}
              focused={focusedCr === cr.name}
              labels={crLabels}
            />
          ))
        )}
      </section>
      {/* Sticky bulk bar docks at the panel bottom; the component self-guards
          (returns null unless >=1 selected OR a settled summary is pending). It
          must stay MOUNTED across the post-run queue drain (crs → empty) so its
          "X approved · Y failed" summary survives long enough to read + Retry —
          hence no crs.length gate here. Per-row buttons coexist. */}
      <BulkActionBar
        selected={Array.from(crSelection.selected)}
        onApprove={bulkApprove}
        onReject={bulkReject}
        onClear={crSelection.clear}
        onComplete={onBulkComplete}
        onProcessingChange={setProcessingIds}
      />
    </div>
  ) : null;

  const notificationSlot = (
    <section
      className="arbor-notif-inbox"
      data-testid="notification-inbox"
      data-count={notifications.length}
    >
      {notifications.length === 0 ? (
        <p data-testid="notification-inbox-empty">No notifications.</p>
      ) : (
        <ul className="arbor-notifications">
          {notifications.map((n) => (
            <NotificationItem
              key={n.name}
              notification={n}
              onAcknowledge={(p) => acknowledge(p.notification as string)}
            />
          ))}
        </ul>
      )}
    </section>
  );

  const delegationSlot = snap ? (
    <DelegationControl
      sheet={sheetName}
      grants={snap.viewer?.branch_grants ?? []}
      delegatableNodes={snap.nodes.filter((n) => n.can_change_structure)}
      nodeLabel={(node) => {
        const n = snap.nodes.find((x) => x.name === node);
        const lbl = n?.label;
        return (Array.isArray(lbl) ? lbl.join(", ") : lbl) || node;
      }}
      onDelegate={delegate}
      onRevoke={revoke}
    />
  ) : null;

  const delegationCount = snap?.viewer?.branch_grants?.length ?? 0;

  // Global Roles admin (IA fix). Role data is SITE-WIDE — listRoles /
  // listRoleApplications / listRoleGrants take no sheet — so role administration is
  // NOT a per-sheet Governance tab anymore: an admin-only header button opens the
  // RolesModal (assign/revoke + applications inbox). The badge counts pending
  // applications so the admin sees actionable role work at a glance.
  const pendingRoleApplications = roleApplications.filter((a) => a.status === "proposed").length;

  // Activity tab (change history). Always provided when the sheet has loaded — an
  // always-on slot keeps the governance panel reachable (the ActivityPanel renders
  // its own empty state). The panel self-fetches/pages/filters; refreshKey re-runs
  // page 1 after a mutation, and onCount feeds the tab badge (count + hasMore).
  const activitySlot = snap ? (
    <ActivityPanel client={client} sheet={sheetName} refreshKey={activityRefreshKey} />
) : null;

  // AUTH GATE render branch. Only a client that ACTUALLY exposes whoami is gated
  // (the public password build); a mocked/test client without the surface is a
  // passthrough so existing integration tests keep rendering the sheet. While
  // whoami resolves we show a neutral splash; a Guest gets <LoginScreen>.
  if (hasWhoami) {
    if (whoami.loading) {
      return (
        <main className="arbor-app arbor-splash" data-testid="auth-splash">
          <p>Loading…</p>
        </main>
      );
    }
    if (!whoami.authenticated) {
      return <LoginScreen onAuthenticated={() => void whoami.refetch()} ssoUrl={whoami.redirectTo} />;
    }
  }

  // Impersonation viewer hints: prefer the live whoami envelope (freshest), then
  // fall back to the snapshot viewer block. The banner shows while impersonating;
  // the admin's "Act as…" picker lives in the ⋯ menu.
  const impersonating = whoami.impersonating || (snap?.viewer?.impersonating ?? false);
  const effectiveUser = whoami.user ?? snap?.actor ?? null;
  const realUser = whoami.real_user ?? snap?.viewer?.real_user ?? null;

  const heading = sheetHeading(snap?.sheet.name ?? sheetName, snap?.sheet.title);
  const access = snap ? accessSummary(snap) : null;
  const nodeCount = snap?.nodes.length ?? 0;

  const moreItems: MoreMenuItem[] = [];
  if (canConfigProcess) {
    moreItems.push({
      key: "settings",
      section: "Sheet",
      label: "Settings",
      testId: "sheet-settings-button",
      title: "Sheet Settings",
      onSelect: openSettings,
    });
  }
  moreItems.push(
    {
      key: "data",
      section: "Sheet",
      label: "Import / export",
      testId: "data-disclosure",
      onSelect: () => setDataOpen(true),
    },
    {
      key: "tokens",
      section: "Account",
      label: "Agent tokens",
      testId: "agent-tokens-button",
      onSelect: () => setAgentTokensOpen(true),
    },
  );
  if (isAdmin) {
    moreItems.push({
      key: "roles",
      section: "Admin",
      label: "Roles",
      testId: "roles-admin-button",
      badge: pendingRoleApplications,
      title: pendingRoleApplications > 0 ? `${pendingRoleApplications} pending role requests` : undefined,
      onSelect: () => setRolesOpen(true),
    });
    if (!impersonating) {
      moreItems.push({
        key: "act-as",
        section: "Admin",
        label: "Act as…",
        testId: "act-as-open",
        onSelect: () => setActAsOpen(true),
      });
    }
  }

  const importExport = snap ? (
    <ErrorBoundary label="import-export">
      <ImportExport
        snapshot={snap}
        targetSheet={sheetName}
        onExport={(text) => downloadJson(`${snap.sheet.name}.json`, text)}
        onConfirmImport={async (steps) => {
          // Replay the governed plan in order (columns → nodes), awaiting
          // each. Source node names don't exist in the target sheet, so map
          // each source name (_src) to the new node id and rewrite child
          // parent references as we go. Then refetch + signal completion.
          const idMap: Record<string, string> = {};
          for (const step of steps) {
            if (step.action === "addNode") {
              const { _src, parent, ...rest } = step.params as Record<string, unknown>;
              const realParent = typeof parent === "string" ? (idMap[parent] ?? null) : null;
              const out = await sheet.dispatch("addNode", { ...rest, parent: realParent });
              const newId = (out.data as { node?: string } | undefined)?.node;
              if (typeof _src === "string" && newId) idMap[_src] = newId;
            } else {
              await sheet.dispatch(step.action, step.params);
            }
          }
          await sheet.refetch();
          sheet.setBanner({ kind: "saved", message: "Import completed" });
          setDataOpen(false);
        }}
      />
    </ErrorBoundary>
  ) : null;

  const emptySheet = (
    <div className="arbor-empty-card" data-testid="empty-sheet">
      <h3>This sheet has no rows yet</h3>
      <p>
        Rows form a tree: add a few top-level items, then nest work under them. Add columns
        for owner, status, dates and so on with the + in the header.
      </p>
      {!preview && (
        <div className="arbor-empty-actions">
          <button
            type="button"
            className="arbor-btn-primary"
            data-testid="empty-add-row"
            onClick={() => addNode(null)}
          >
            Add the first row
          </button>
          <button type="button" data-testid="empty-import" onClick={() => setDataOpen(true)}>
            Import JSON
          </button>
          <button
            type="button"
            data-testid="empty-ask-agent"
            onClick={() => openPanel("agent")}
          >
            Ask the agent to draft rows
          </button>
        </div>
      )}
    </div>
  );

  return (
    <main
      className="arbor-app arbor-sheet-page"
      data-view-mode={viewMode}
      data-panel-open={panel.open ? "true" : undefined}
    >
      {impersonating && (
        <ImpersonationBar
          isAdmin={isAdmin}
          impersonating={impersonating}
          effectiveUser={effectiveUser}
          realUser={realUser}
          onBegin={beginImpersonation}
          onStop={endImpersonation}
        />
      )}
      <header className="arbor-appbar">
        {/* Back to the sheet-list home. Navigation is URL-driven: the home is the
            same path with no ?sheet= param (index.tsx renders <SheetList/> then). */}
        <nav className="arbor-crumb" aria-label="Breadcrumb">
          <a
            className="arbor-back-link"
            data-testid="back-to-sheets"
            href={typeof window !== "undefined" ? window.location.pathname : "/"}
          >
            <span className="arbor-logo" aria-hidden="true">
              A
            </span>
            All sheets
          </a>
          <span className="arbor-crumb-sep" aria-hidden="true">
            /
          </span>
        </nav>
        <div className="arbor-appbar-title">
          <h1 data-testid="sheet-name" className={heading.untitled ? "is-untitled" : undefined}>
            {heading.text}
          </h1>
          {heading.idChip && (
            <span
              className="arbor-sheet-id"
              data-testid="sheet-id"
              title="Sheet id — used in links and the API"
            >
              {heading.idChip}
            </span>
          )}
          {snap && (
            <span className="arbor-appbar-meta" data-testid="node-count">
              {nodeCount} {nodeCount === 1 ? "node" : "nodes"}
            </span>
          )}
        </div>
        {/* URL-driven nav (index.tsx routes these): this sheet's process
            Dashboard (?sheet=<name>&dashboard=1) and the cross-sheet Inbox. */}
        <nav className="arbor-tabs" data-testid="app-nav" aria-label="Sheet views">
          <span className="arbor-tab is-active" aria-current="page">
            Table
          </span>
          <a
            className="arbor-tab arbor-nav-link"
            data-testid="nav-dashboard"
            href={`?sheet=${encodeURIComponent(sheetName)}&dashboard=1`}
          >
            Dashboard
            {processBadge && (processBadge.pending > 0 || processBadge.breached > 0) && (
              <span
                className="arbor-process-badge"
                data-testid="process-badge"
                data-breached={processBadge.breached > 0}
              >
                {processBadge.breached > 0 && (
                  <span
                    className="arbor-process-badge-breached"
                    data-testid="process-badge-breached"
                    title="Rows past their process deadline"
                  >
                    {processBadge.breached} out of SLA
                  </span>
                )}
                {processBadge.pending > 0 && (
                  <span
                    className="arbor-process-badge-pending"
                    data-testid="process-badge-pending"
                    title="Rows waiting on a process step"
                  >
                    {processBadge.pending} pending
                  </span>
                )}
              </span>
            )}
          </a>
        </nav>
        <div className="arbor-appbar-spacer" />
        {snap && (
          <div className="arbor-appbar-actions">
            <PresenceStack viewers={viewers} self={snap.actor} />
            <SubscriptionControl
              sheet={sheetName}
              subscribed={snap.viewer?.subscribed ?? false}
              subscriptionName={snap.viewer?.subscription ?? undefined}
              onSubscribe={(params) =>
                void sheet
                  .dispatch("subscribe", {
                    scope: "sheet",
                    target: sheetName,
                    event_types: ["CHANGE_PROPOSED", "CHANGE_APPROVED"],
                    delivery: "in-app",
                    ...params,
                  })
                  .then(() => sheet.refetch())
              }
              onUnsubscribe={(params) =>
                void sheet.dispatch("unsubscribe", params).then(() => sheet.refetch())
              }
            />
            <a className="arbor-ibtn" data-testid="nav-inbox" href="?inbox=1" title="Inbox">
              <InboxIcon size={16} />
              <span>Inbox</span>
            </a>
            <MoreMenu
              items={moreItems}
              open={openPopover === "more"}
              onOpenChange={(o) => setOpenPopover(o ? "more" : null)}
            />
          </div>
        )}
      </header>

      {snap && (
        <div
          className={`arbor-sheet-toolbar${preview ? " is-preview" : ""}`}
          data-testid="sheet-toolbar"
          data-mode={viewMode}
        >
          <ViewModeToggle mode={viewMode} onChange={changeViewMode} pendingCount={pendingChanges} />
          <span className="arbor-vsep" aria-hidden="true" />
          {/* Presentation-only view controls (hide/reorder/resize). Lists ONLY
              the read-ACL-filtered snapshot columns and emits a SheetView. */}
          <ToolbarPopover
            testId="view-disclosure"
            label="View"
            icon={<ColumnsIcon size={16} />}
            open={openPopover === "view"}
            onOpenChange={(o) => setOpenPopover(o ? "view" : null)}
          >
            <ViewMenu
              columns={snap.columns}
              view={sheet.view}
              onChange={sheet.setView}
              // The one place a column order becomes SHARED. ViewMenu still
              // dispatches nothing itself — it hands us the resolved order.
              onSaveSharedOrder={saveSharedColumnOrder}
              // A read-filtered column list cannot express the COMPLETE
              // order setColumnOrder demands, so the affordance is
              // withdrawn rather than offered and failed.
              columnsFiltered={snap.viewer?.columns_filtered}
            />
          </ToolbarPopover>
          {/* Named arrangements persisted server-side. Nothing is
              auto-applied: the list loads, the user picks. */}
          <ToolbarPopover
            testId="saved-views-disclosure"
            label="Saved views"
            icon={<LayoutIcon size={16} />}
            open={openPopover === "saved"}
            onOpenChange={(o) => setOpenPopover(o ? "saved" : null)}
          >
            <SavedViewsMenu
              sheet={sheetName}
              view={sheet.view}
              onApply={sheet.applyView}
              client={client}
            />
          </ToolbarPopover>
          <div
            className="arbor-density"
            role="group"
            aria-label="Row density"
            data-testid="density-toggle"
          >
            {(["compact", "comfortable", "expand"] as const).map((d) => {
              const name = d === "compact" ? "Compact" : d === "comfortable" ? "Cozy" : "Expand";
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={density === d}
                  aria-label={name}
                  title={d === "expand" ? "Expand — wrap long text" : name}
                  data-testid={`density-${d}`}
                  onClick={() => setDensity(d)}
                >
                  <DensityIcon density={d} size={16} />
                </button>
              );
            })}
          </div>
          <div className="arbor-appbar-spacer" />
          <ToolbarPopover
            testId="access-disclosure"
            label={access?.label ?? ""}
            icon={<ShieldIcon size={15} />}
            className={`arbor-access${access?.ownsSheet ? " is-owner" : ""}`}
            open={openPopover === "access"}
            onOpenChange={(o) => setOpenPopover(o ? "access" : null)}
          >
            {access && (
              <AccessPopover
                snap={snap}
                summary={access}
                roles={roles}
                onApplyRole={(p) => roleOp("applyForRole", p)}
              />
            )}
          </ToolbarPopover>
          <button
            type="button"
            className="arbor-tb-btn arbor-tb-outline"
            data-testid="open-requests"
            aria-pressed={panel.open && panel.tab === "requests"}
            aria-label={`Requests${crs.length ? ` (${crs.length} open)` : ""}`}
            title="Change requests, notifications, delegations"
            onClick={() => togglePanel("requests")}
          >
            <PullRequestIcon size={15} />
            <span className="arbor-tb-label">Requests</span>
            {crs.length > 0 && <span className="arbor-soft-badge">{crs.length}</span>}
          </button>
          <button
            type="button"
            className="arbor-tb-btn arbor-tb-outline"
            data-testid="open-agent"
            aria-pressed={panel.open && panel.tab === "agent"}
            aria-label="Ask agent"
            title="Ask the sheet agent"
            onClick={() => togglePanel("agent")}
          >
            <SparklesIcon size={15} />
            <span className="arbor-tb-label">Ask agent</span>
          </button>
          {preview ? (
            <>
              <span className="arbor-preview-msg" data-testid="proposed-message" role="status">
                <strong>Read-only preview</strong>
                {" · "}
                {pendingChanges > 0
                  ? `${pendingChanges} pending ${pendingChanges === 1 ? "change" : "changes"} applied`
                  : "nothing is pending, so this matches Live"}
              </span>
              <button
                type="button"
                data-testid="proposed-back-to-live"
                onClick={() => changeViewMode("live")}
              >
                Back to Live
              </button>
            </>
          ) : (
            // Root-level add (parent=null). Shown for everyone — a non-owner
            // click files a CR, like any other governed write.
            <button
              type="button"
              className="arbor-add-node arbor-btn-primary"
              data-testid="add-root-node"
              onClick={() => addNode(null)}
            >
              <PlusIcon size={14} />
              <span>Add node</span>
            </button>
          )}
        </div>
      )}

      {sheet.banner && (
        <div
          className={`arbor-banner arbor-toast is-${sheet.banner.kind}`}
          role={sheet.banner.kind === "error" ? "alert" : "status"}
          data-testid="banner"
          data-kind={sheet.banner.kind}
        >
          <span className="arbor-toast-msg">{sheet.banner.message}</span>
          {sheet.banner.change_request && (
            <button
              type="button"
              className="arbor-toast-action"
              data-testid="banner-cr"
              data-change-request={sheet.banner.change_request}
              onClick={() => focusCr(sheet.banner?.change_request ?? null)}
            >
              View request
            </button>
          )}
          <button
            type="button"
            className="arbor-toast-close"
            data-testid="banner-close"
            aria-label="Dismiss"
            onClick={() => sheet.setBanner(null)}
          >
            ×
          </button>
        </div>
      )}

      {snap ? (
        <div className="arbor-body">
          <section className="arbor-main">
            <div className="arbor-tree-card" data-density={density}>
              <ErrorBoundary label="tree-table">
              <TreeTable
                columns={sheet.columns}
                // Proposed preview renders the OVERLAID nodes (pending cell values
                // + relocated moves); Live renders the real sheet.nodes as today.
                nodes={preview && overlay ? overlay.nodes : sheet.nodes}
                // Column widths always measure the live tree, so switching
                // modes never moves the grid.
                measureNodes={sheet.nodes}
                labelColumn={snap.label_column}
                collapsed={sheet.collapsed}
                onToggle={sheet.toggle}
                pendingCell={pendingCell}
                pendingTitle={pendingTitle}
                pendingCount={pendingCount}
                draftCell={draftCell}
                // Comments: the per-cell summary glyph (from the snapshot) + the
                // click handler that opens the drawer. In Proposed preview the Cell
                // itself withholds the glyph, so the drawer never opens there.
                commentSummary={sheet.commentSummary}
                onOpenComments={openComments}
                onOpenPending={openPending}
                isPendingMove={isPendingMove}
                onCommitCell={commitCell}
                onMove={move}
                onColumnSettings={preview ? undefined : setEditingColumn}
                onDeleteNode={del}
                onAddChild={(n) => addNode(n.name)}
                onAddSibling={(n) => addNode(n.parent ?? null)}
                onEdit={startEditNode}
                editingNode={editingNode}
                editSignal={editSignal}
                emptyState={emptySheet}
                onCreateColumn={quickAddColumn}
                // Header drag = reorder MY view (no round-trip, no approval).
                onReorderColumns={reorderColumnsInView}
                // Read-only Proposed preview: static cells, no drag, no row
                // actions; proposed cells + relocated rows are styled distinctly.
                preview={preview}
                proposedCell={proposedCell}
                movedNode={movedNode}
              />
              </ErrorBoundary>
            </div>
            {/* Draft flow — the "Review N change(s)" bar. Mounted ONLY while the
                viewer has >=1 unsubmitted draft (owners commit directly and never
                see it) and not in the read-only preview. */}
            {sheet.draftCount > 0 && !preview && (
              <DraftReviewBar
                count={sheet.draftCount}
                approvers={Array.from(new Set(draftRows.map((d) => d.approver)))}
                onReview={() => setDraftReviewOpen(true)}
              />
            )}
            {editingColumn && (
              <div
                className="arbor-modal-backdrop"
                data-testid="column-settings-modal"
                onClick={(e) => {
                  // Backdrop click (outside the panel) closes the editor.
                  if (e.target === e.currentTarget) setEditingColumn(null);
                }}
              >
                <div className="arbor-modal">
                  <header className="arbor-modal-head">
                    <span>Column: {editingColumn.label}</span>
                    <button
                      type="button"
                      data-testid="cs-close"
                      aria-label="Close"
                      onClick={() => setEditingColumn(null)}
                    >
                      ✕
                    </button>
                  </header>
                  <ErrorBoundary label="column-settings-modal" resetKeys={[editingColumn.name]}>
                    <ColumnSettings
                      sheet={sheetName}
                      column={editingColumn}
                      canConfigure={editingColumn.can_edit}
                      canGrant={
                        snap.actor === editingColumn.column_owner ||
                        snap.actor === snap.sheet.structural_owner
                      }
                      onUpdate={(params) => columnOp("updateColumn", params)}
                      onDelete={(params) => columnOp("deleteColumn", params)}
                      onGrant={(params) => columnOp("grantColumn", params)}
                    />
                  </ErrorBoundary>
                </div>
              </div>
            )}
          </section>
          <ErrorBoundary label="side-panel">
            <SidePanel
              open={panel.open}
              tab={panel.tab}
              onTabChange={(tab) => setPanel({ open: true, tab })}
              onClose={closePanel}
              requestCount={crs.length}
              requests={
                <ErrorBoundary label="governance-panel">
                  <GovernancePanel
                    embedded
                    changeRequestCount={crs.length}
                    notificationCount={notifications.length}
                    delegationCount={delegationCount}
                    activityCount={0}
                    changeRequests={crSlot}
                    notifications={notificationSlot}
                    delegations={delegationSlot}
                    activity={null}
                    selectTab="changeRequests"
                    selectSignal={crFocusSignal}
                  />
                </ErrorBoundary>
              }
              activity={activitySlot}
              agent={
                <ErrorBoundary label="agent-sidebar">
                  <AgentSidebar
                    client={client}
                    sheet={sheetName}
                    onCrChip={(cr) => focusCr(cr)}
                    onActionObserved={() => void sheet.refetch()}
                  />
                </ErrorBoundary>
              }
              comments={
                commentCell ? (
                  <ErrorBoundary label="comment-drawer" resetKeys={[commentCell.node, commentCell.column]}>
                    <CommentDrawer
                      embedded
                      open
                      cell={commentCell}
                      comments={commentThread}
                      readOnly={preview}
                      onPost={postComment}
                      onResolve={resolveComment}
                      onReopen={reopenComment}
                      onDelete={deleteComment}
                      onClose={closeComments}
                    />
                  </ErrorBoundary>
                ) : null
              }
            />
          </ErrorBoundary>
          {/* Unified Sheet Settings modal (consolidates Process + Webhooks + per-
              column config + Add-column). Structural-owner / admin gated. Seeds the
              Columns/Process/Webhooks tabs from the single getSheetDefinition read
              (the SAME capability the LLM agent uses); the Process tab additionally
              takes the host's getProcess-loaded ProcessDef so the canvas hydrates
              with the process TITLE the lean definition omits. */}
          {canConfigProcess && settingsOpen && (
            <ErrorBoundary
              label="sheet-settings"
              resetKeys={[settingsTab]}
              fallback={(_err, reset) => (
                <div
                  className="arbor-modal-backdrop"
                  data-testid="sheet-settings-error-backdrop"
                  onClick={(e) => {
                    // Keep the modal dismissible even after the body crashed: a
                    // backdrop click closes the settings surface entirely.
                    if (e.target === e.currentTarget) setSettingsOpen(false);
                  }}
                >
                  <div className="arbor-modal">
                    <div className="arbor-banner is-error" role="alert" data-testid="error-boundary-sheet-settings">
                      <span>This panel hit an error.</span>
                      <button
                        type="button"
                        data-testid="error-boundary-sheet-settings-reset"
                        onClick={reset}
                      >
                        Try again
                      </button>
                    </div>
                  </div>
                </div>
              )}
            >
              <SheetSettings
                sheet={sheetName}
                client={client}
                canConfigProcess={canConfigProcess}
                initialTab={settingsTab}
                processDef={processDef}
                roles={roles}
                onClose={() => setSettingsOpen(false)}
                onDefineProcess={defineProcessOp}
                onEnableProcess={enableProcessOp}
                onDisableProcess={disableProcessOp}
                onAddColumn={(params) => columnOp("addColumn", params)}
                onUpdateColumn={(params) => columnOp("updateColumn", params)}
                onDeleteColumn={(params) => columnOp("deleteColumn", params)}
                onGrantColumn={(params) => columnOp("grantColumn", params)}
              />
            </ErrorBoundary>
          )}
          {/* Global Roles admin modal — admin-only, header-launched. Mounted only
              when open; reuses the .arbor-modal shell (like ColumnSettings). Every
              write funnels through roleOp (refresh roles + snapshot). */}
          {isAdmin && rolesOpen && (
            <ErrorBoundary label="roles-modal">
              <RolesModal
                isAdmin={isAdmin}
                roles={roles}
                grants={roleGrants}
                applications={roleApplications}
                onClose={() => setRolesOpen(false)}
                onAssign={(p) => roleOp("assignRole", p)}
                onRevoke={(p) => roleOp("revokeRole", p)}
                onApprove={(p) => roleOp("approveRoleApplication", p)}
                onReject={(p) => roleOp("rejectRoleApplication", p)}
                onWithdraw={(p) => roleOp("withdrawRoleApplication", p)}
                users={adminUsers}
                selfEmail={effectiveUser}
                onCreateRole={(p) => {
                  // Standalone admin face (arbor.admin.*), not a capability —
                  // call the client directly, then refresh the role catalog.
                  if (client.createRole) void client.createRole(p).then(refreshRoles).catch(() => {});
                }}
                onUpdateRole={(p) => {
                  if (client.updateRole) void client.updateRole(p).then(refreshRoles).catch(() => {});
                }}
                onSetUser={(p) => {
                  if (client.setUser) void client.setUser(p).then(refreshUsers).catch(() => {});
                }}
              />
            </ErrorBoundary>
          )}
          {dataOpen && (
            <div
              className="arbor-modal-backdrop"
              data-testid="data-modal"
              onClick={(e) => {
                if (e.target === e.currentTarget) setDataOpen(false);
              }}
            >
              <div className="arbor-modal arbor-modal-sm" role="dialog" aria-label="Import / export">
                <header className="arbor-modal-head">
                  <span>Import / export</span>
                  <button
                    type="button"
                    data-testid="data-modal-close"
                    aria-label="Close"
                    onClick={() => setDataOpen(false)}
                  >
                    ✕
                  </button>
                </header>
                {importExport}
              </div>
            </div>
          )}
          {actAsOpen && isAdmin && !impersonating && (
            <div
              className="arbor-modal-backdrop"
              data-testid="act-as-modal"
              onClick={(e) => {
                if (e.target === e.currentTarget) setActAsOpen(false);
              }}
            >
              <div className="arbor-modal arbor-modal-sm" role="dialog" aria-label="Act as another user">
                <header className="arbor-modal-head">
                  <span>Act as…</span>
                  <button
                    type="button"
                    data-testid="act-as-close"
                    aria-label="Close"
                    onClick={() => setActAsOpen(false)}
                  >
                    ✕
                  </button>
                </header>
                <p className="arbor-modal-note">
                  Every edit is recorded as them, with you as the real actor.
                </p>
                <ImpersonationBar
                  isAdmin={isAdmin}
                  impersonating={false}
                  effectiveUser={effectiveUser}
                  realUser={realUser}
                  onBegin={(user, reason) => {
                    setActAsOpen(false);
                    beginImpersonation(user, reason);
                  }}
                  onStop={endImpersonation}
                />
              </div>
            </div>
          )}
          {/* Agent Tokens modal — self-service, mounted only when open. It owns
              its own token list (client.listAgentTokens) and passes the sheet in
              view so a minted token defaults to that sheet alone. */}
          {agentTokensOpen && (
            <ErrorBoundary label="agent-tokens-modal">
              <AgentTokensModal
                sheet={sheetName}
                client={client}
                onClose={() => setAgentTokensOpen(false)}
              />
            </ErrorBoundary>
          )}
          {/* Draft flow — the Draft Review modal. Mounted only when open; reuses
              the shared .arbor-modal shell. Groups the staged drafts by resolved
              approver, shows each old → new diff, and routes discard/submit
              through useSheet. */}
          {draftReviewOpen && (
            <ErrorBoundary label="draft-review-modal">
              <DraftReviewModal
                drafts={draftRows}
                onClose={() => setDraftReviewOpen(false)}
                onSubmit={submitDrafts}
                onDiscardOne={(node, column) => void sheet.discardDraft(node, column)}
                onDiscardAll={() => {
                  void sheet.discardAllDrafts();
                  setDraftReviewOpen(false);
                }}
              />
            </ErrorBoundary>
          )}
        </div>
      ) : (
        <p data-testid="empty-shell">Loading…</p>
      )}
    </main>
  );
}

// Minimal seeded render used by the back-compat test path.
function SeededShell({ snapshot }: { snapshot: Snapshot }): JSX.Element {
  return (
    <main className="arbor-app">
      <h1>Arbor</h1>
      <p>Governed, API-first, agent-native tree tables.</p>
      <p data-testid="sheet-name">Sheet: {snapshot.sheet.name}</p>
      <p data-testid="node-count">{snapshot.nodes.length} nodes</p>
      <TreeTable
        columns={snapshot.columns}
        nodes={snapshot.nodes}
        labelColumn={snapshot.label_column}
        collapsed={new Set()}
        onToggle={() => {}}
        pendingCell={() => false}
        isPendingMove={() => false}
        onCommitCell={() => {}}
        onMove={() => {}}
      />
    </main>
  );
}
