// The snapshot-driven TreeTable. Renders rows in NestedSet order, manages
// expand/collapse (local view state — never an executeAction, WEB_UI-006), and
// routes every cell commit / drag-drop move into executeAction via the shared
// dispatch. Move params are computed purely (computeMove) and illegal drops are
// suppressed before any round-trip (WEB_UI-044/-045).

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { CellCommentSummary, SnapshotColumn, SnapshotNode } from "../api";
import { buildVisibleRows, computeMove, type DropPosition } from "../lib/tree";
import { isSuggestOnly, labelColumnWidth, layoutColumns, nodeLabelText } from "../lib/layout";
import { approvalText, approversOf } from "../lib/access";
import { TreeRow } from "./TreeRow";
import { GearIcon, PencilIcon } from "./icons";

// Whether a horizontally-scrolling viewport is clipping content to the left
// and/or right of the current scroll position. Pure + exported so the
// scroll-shadow logic is unit-testable without a DOM. A 1px epsilon absorbs
// sub-pixel scrollWidth/clientWidth rounding so the right cue reliably clears
// at the true end of travel (UX P1-3).
export type OverflowMetrics = { scrollLeft: number; clientWidth: number; scrollWidth: number };
export type OverflowState = { left: boolean; right: boolean };
export function computeOverflowState(m: OverflowMetrics): OverflowState {
  const EPS = 1;
  const maxScroll = m.scrollWidth - m.clientWidth;
  // Nothing overflows (table fits): no cues either side.
  if (maxScroll <= EPS) return { left: false, right: false };
  return {
    left: m.scrollLeft > EPS,
    right: m.scrollLeft < maxScroll - EPS,
  };
}

export type TreeTableProps = {
  columns: SnapshotColumn[];
  nodes: SnapshotNode[];
  labelColumn: string | null;
  collapsed: Set<string>;
  onToggle: (node: string) => void;
  // Per-cell pending suggestion: boolean marker + an optional tooltip string
  // ("N pending · <requester> → <value>"), both keyed by (node, column).
  pendingCell: (node: string, column: string) => boolean;
  pendingTitle?: (node: string, column: string) => string | undefined;
  // How many open suggestions target this cell (for the count badge).
  pendingCount?: (node: string, column: string) => number;
  // Draft flow — does this cell carry an UNSUBMITTED local draft? Drives the
  // cell's "unsaved draft" treatment (distinct from the pending dot). Optional so
  // seeded/standalone renders need not supply it.
  draftCell?: (node: string, column: string) => boolean;
  // Per-cell comment summary (open/resolved/unread) keyed by (node, column),
  // sparse: undefined when the cell has no comments. Drives the cell glyph.
  commentSummary?: (node: string, column: string) => CellCommentSummary | undefined;
  // Open the comment drawer for a cell. Threaded to the Cell glyph; omitted =>
  // no glyph (e.g. a client without comment endpoints).
  onOpenComments?: (node: string, column: string) => void;
  onOpenPending?: (node: string, column: string) => void;
  isPendingMove: (node: string) => boolean;
  onCommitCell: (node: SnapshotNode, column: SnapshotColumn, value: unknown) => void;
  onMove: (params: { node: string; new_parent: string | null; after: string | null }) => void;
  // Open the schema editor for a data column (configure / delete / reassign
  // ownership). Optional so seeded/standalone renders need not supply it.
  onColumnSettings?: (column: SnapshotColumn) => void;
  // Delete a node (two-step confirm in the row). Optional.
  onDeleteNode?: (node: SnapshotNode) => void;
  // Add a child under a given node (per-row "+" affordance). Optional; shown
  // for everyone (a non-owner click files a CR) — NOT gated on ownership.
  onAddChild?: (node: SnapshotNode) => void;
  // Add a SIBLING of a given node (a new node under that node's parent).
  // Optional; shown for everyone (a non-owner click files a CR) — NOT gated.
  onAddSibling?: (node: SnapshotNode) => void;
  // Put a node's LABEL cell into inline edit (the per-row edit-pencil). Optional;
  // shown for everyone (a non-owner's commit files a CR) — NOT gated.
  onEdit?: (node: SnapshotNode) => void;
  // Which node's label cell should currently open its inline editor, plus a
  // monotonic signal the shell bumps on each edit-pencil click. The matching
  // row receives the signal so its label Cell enters edit mode + focuses.
  editingNode?: string | null;
  editSignal?: number;
  emptyState?: ReactNode;
  // Nodes the Item column width is measured from. The Proposed preview passes
  // the LIVE nodes here so both modes share one geometry.
  measureNodes?: SnapshotNode[];
  // Proposed-view READ-ONLY preview: no drag handle, no per-row action cluster,
  // no cell editing (Cells render static). Chevron expand/collapse still works.
  preview?: boolean;
  // In preview, does this (node, column) cell show a PROPOSED value? Drives the
  // Cell's distinct "proposed" treatment.
  proposedCell?: (node: string, column: string) => boolean;
  // In preview, was this node relocated by an open move CR? Drives the row's
  // "moved · proposed" tag.
  movedNode?: (node: string) => boolean;
  // Quick-add column (the ghost column): called with the LABEL and the column
  // the new one goes immediately to the RIGHT of (its id, or null to append) —
  // the host derives the field key, passes `after` to addColumn, and lets the
  // server default type/owner. Presence turns on a hover-revealed "+" on EVERY
  // data column header; the ghost column itself exists only while the inline
  // label editor is open (no reserved blank column).
  onCreateColumn?: (label: string, after: string | null) => void;
  // Drag a column header to reorder MY VIEW: called with the dragged column's
  // id and the id of the column it was dropped on. Presentation only — the host
  // reorders its SheetView and dispatches NOTHING (promoting an arrangement to
  // the shared stored order is a separate, explicit action). Omitted => headers
  // are not draggable.
  onReorderColumns?: (from: string, to: string) => void;
};

export function TreeTable(props: TreeTableProps): JSX.Element {
  const {
    columns,
    nodes,
    labelColumn,
    collapsed,
    onToggle,
    pendingCell,
    pendingTitle,
    pendingCount,
    draftCell,
    commentSummary,
    onOpenComments,
    onOpenPending,
    isPendingMove,
    onCommitCell,
    onMove,
    onColumnSettings,
    onDeleteNode,
    onAddChild,
    onAddSibling,
    onEdit,
    editingNode,
    editSignal,
    emptyState,
    measureNodes,
    preview,
    proposedCell,
    movedNode,
    onCreateColumn,
    onReorderColumns,
  } = props;

  const dragged = useRef<SnapshotNode | null>(null);
  const [, force] = useState(0);
  // Ghost-column inline creator state. Activated by the hover "+" on ANY data
  // column header ("insert to the right of THIS one"); Enter submits the label
  // (everything else defaults), Esc/blur cancels — and the ghost column
  // vanishes with the editor. `after` is the anchor column's id (null = append,
  // which is what the last column's "+" and the label-column "+" both mean);
  // `index` is where the ghost column sits AMONG THE DATA COLUMNS, so the
  // header and every row's pad cell land at the same slot.
  const [ghost, setGhost] = useState<{ after: string | null; index: number } | null>(null);
  const [ghostLabel, setGhostLabel] = useState("");
  const ghostInputRef = useRef<HTMLInputElement | null>(null);
  const openGhost = (after: string | null, index: number) => {
    setGhostLabel("");
    setGhost({ after, index });
  };
  const closeGhost = () => {
    setGhost(null);
    setGhostLabel("");
  };
  useEffect(() => {
    if (ghost && ghostInputRef.current) {
      ghostInputRef.current.focus();
      // Optional call: jsdom (vitest) has no scrollIntoView.
      ghostInputRef.current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [ghost]);
  const submitGhost = () => {
    const label = ghostLabel.trim();
    const after = ghost?.after ?? null;
    closeGhost();
    if (label && createColumn) createColumn(label, after);
  };
  // Live drop indicator: which row the drag is currently over + where it would
  // land (before / inside / after), so a horizontal line (or "drop-into" tint)
  // shows the destination clearly instead of leaving the user guessing.
  const [dropHint, setDropHint] = useState<{ node: string; pos: DropPosition } | null>(null);
  const clearDropHint = useCallback(() => setDropHint(null), []);

  // Right/left scroll-shadow affordance: a soft fading overlay on whichever
  // edge is clipping columns, so a wide matrix doesn't silently lose columns off
  // the right with no signifier. Toggled via data-overflow-* attributes the CSS
  // ::before/::after gradients key off (UX P1-3).
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const syncOverflow = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    setViewportWidth((w) => (w === el.clientWidth ? w : el.clientWidth));
    const { left, right } = computeOverflowState({
      scrollLeft: el.scrollLeft,
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    });
    el.toggleAttribute("data-overflow-left", left);
    el.toggleAttribute("data-overflow-right", right);
  }, []);
  // Initialize on mount/layout (after the table measures) and keep in sync on
  // window resize. Scroll is handled inline on the element (see onScroll below).
  useLayoutEffect(syncOverflow);
  useEffect(() => {
    window.addEventListener("resize", syncOverflow);
    // The side panel can narrow the grid without a window resize.
    const el = viewportRef.current;
    const ro =
      el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => syncOverflow()) : null;
    if (el && ro) ro.observe(el);
    return () => {
      window.removeEventListener("resize", syncOverflow);
      ro?.disconnect();
    };
  }, [syncOverflow]);

  const rows = buildVisibleRows(nodes, collapsed);
  const dataColumns = columns.filter((c) => !c.is_label);
  // Proposed preview is READ-ONLY (same reason the per-row cluster is withheld
  // below): no per-header "+", so the preview offers no way to write.
  const createColumn = preview ? undefined : onCreateColumn;
  // Reordering my own view is presentation state, not a write — but the
  // Proposed preview is read-only in every respect, so it stays static there.
  const reorderColumns = preview ? undefined : onReorderColumns;

  // Column-header drag state: the column id being dragged and the header
  // currently hovered (drives the drop-indicator border). Kept entirely
  // separate from the ROW drag (`dragged`, a grip-handle drag on a TreeRow) —
  // the two never interleave because each has its own dedicated grip.
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const dropOntoColumn = (target: string): void => {
    const from = dragCol;
    setDragCol(null);
    setOverCol(null);
    if (!from || from === target || !reorderColumns) return;
    reorderColumns(from, target);
  };
  // Where the ghost header / `<col>` / row pad go, clamped to the columns that
  // exist right now. `ghost.index` is captured at click time; if the sheet lost
  // a column since, an unclamped index renders none of the three and `ghost`
  // stays set — every "+" is gated on `!ghost`, so quick add would disappear
  // until a remount. Clamping degrades to "ghost at the end" instead.
  const ghostIndex = ghost ? Math.min(ghost.index, dataColumns.length) : null;

  // Widths follow content (lib/layout): Item fits its longest label, short
  // types are fixed, long text shares the leftover up to a cap, and a filler
  // column absorbs whatever remains so nothing stretches. Measured from
  // `measureNodes` so Live and Proposed share one geometry.
  const measureFrom = measureNodes ?? nodes;
  const autoLabelWidth = useMemo(() => {
    const all = buildVisibleRows(measureFrom, new Set());
    return labelColumnWidth(all, (r) => nodeLabelText(r.node, labelColumn));
  }, [measureFrom, labelColumn]);
  const labelCol = labelColumn ? columns.find((c) => c.name === labelColumn) : undefined;
  const samples = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const c of dataColumns) {
      out[c.name] = measureFrom.map((n) => {
        const v = n.values[c.name];
        return v == null ? "" : Array.isArray(v) ? v.join(", ") : String(v);
      });
    }
    return out;
  }, [measureFrom, columns]);
  const layout = layoutColumns(
    labelCol,
    dataColumns,
    autoLabelWidth,
    viewportWidth,
    ghostIndex !== null ? GHOST_WIDTH : 0,
    samples,
  );

  const handleDrop = (target: SnapshotNode, position: DropPosition) => {
    const src = dragged.current;
    dragged.current = null;
    setDropHint(null);
    force((n) => n + 1);
    if (!src) return;
    const move = computeMove(src, target, position, nodes);
    if (!move) return; // illegal (cycle/self) — no executeAction (WEB_UI-044/045)
    onMove(move);
  };

  // Update the live drop indicator as the cursor moves over a row. Suppress the
  // hint for an illegal target (dropping a node onto itself/a descendant) so the
  // line never promises a move computeMove would reject.
  const handleDragOver = (target: SnapshotNode, position: DropPosition) => {
    const src = dragged.current;
    if (src && !computeMove(src, target, position, nodes)) {
      setDropHint(null);
      return;
    }
    setDropHint((h) =>
      h && h.node === target.name && h.pos === position ? h : { node: target.name, pos: position },
    );
  };

  // The transient ghost header, rendered at `ghost.index` among the data
  // columns. One element, spliced in at ONE place, so the header can never
  // drift from the rows' pad cell (which uses the same index).
  const ghostHead = ghost ? (
    <th className="arbor-ghost-head" data-testid="ghost-col-head" key="__ghost">
      <input
        ref={ghostInputRef}
        data-testid="ghost-col-input"
        className="arbor-ghost-input"
        placeholder="Column label…"
        aria-label="New column label"
        value={ghostLabel}
        onChange={(e) => setGhostLabel(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submitGhost();
          if (e.key === "Escape") closeGhost();
        }}
        onBlur={closeGhost}
      />
    </th>
  ) : null;

  return (
   <>
   <div
     className="arbor-table-viewport"
     data-testid="table-viewport"
     ref={viewportRef}
     onScroll={syncOverflow}
   >
    <table className="arbor-tree" data-testid="tree-table" style={{ minWidth: layout.total }}>
      <colgroup>
        <col className="arbor-col-label" style={{ width: layout.label }} />
        {dataColumns.map((c, i) => (
          <Fragment key={c.name}>
            {ghostIndex === i && <col className="arbor-col-ghost" style={{ width: GHOST_WIDTH }} />}
            <col style={{ width: layout.data[i] }} />
          </Fragment>
        ))}
        {ghostIndex === dataColumns.length && (
          <col className="arbor-col-ghost" style={{ width: GHOST_WIDTH }} />
        )}
        <col className="arbor-col-fill" />
      </colgroup>
      <thead>
        <tr>
          <th className="arbor-label-head">
            {labelColumn ? labelCol?.label : "Name"}
            {labelCol && !preview && isSuggestOnly(labelCol) && <SuggestBadge column={labelCol} />}
            {createColumn && !ghost && dataColumns.length === 0 && (
              <button
                type="button"
                className="arbor-ghost-hover"
                data-testid="ghost-col-open-label"
                title="Add column"
                aria-label="Add column"
                onClick={() => openGhost(null, 0)}
              >
                +
              </button>
            )}
          </th>
          {dataColumns.map((c, i) => (
            <Fragment key={c.name}>
              {ghostIndex === i && ghostHead}
              <th
                data-testid={`col-head-${c.name}`}
                className={
                  [
                    c.type === "number" ? "is-numeric" : "",
                    dragCol === c.name ? "is-dragging-col" : "",
                    overCol === c.name && dragCol && dragCol !== c.name
                      ? "is-col-drop-target"
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                style={{ width: c.width }}
                // The whole header is the DROP target (a wide, forgiving
                // landing zone); only the grip below starts a drag, so the "+"
                // and the gear keep their clicks.
                // Only a COLUMN drag marks a drop target. A row drag crossing
                // the header used to set it and nothing cleared it, so the next
                // column drag flashed a stale border before its first dragEnter.
                onDragEnter={
                  reorderColumns
                    ? () => {
                        if (dragCol) setOverCol(c.name);
                      }
                    : undefined
                }
                onDragOver={
                  reorderColumns
                    ? (e) => {
                        if (!dragCol) return; // a ROW drag passing over the head
                        e.preventDefault();
                        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                      }
                    : undefined
                }
                onDrop={
                  reorderColumns
                    ? (e) => {
                        if (!dragCol) return;
                        e.preventDefault();
                        dropOntoColumn(c.name);
                      }
                    : undefined
                }
              >
                {/* The drag affordance is its OWN grip, hover-revealed like
                    the "+": making the whole header draggable would swallow the
                    "+"/gear clicks (and fight the row drag). It sits OUTSIDE
                    .arbor-col-head so that span's text stays the bare label.
                    Keyboard users reorder from the View menu's ↑/↓ instead, so
                    the glyph is aria-hidden rather than a fake button. */}
                {reorderColumns && (
                  <span
                    className="arbor-col-grip"
                    // Keyed on `field` for the same reason the "+" is: the
                    // column id is a random server autoname, so an e2e that
                    // just created a column could not address its grip.
                    data-testid={`col-grip-${c.field}`}
                    draggable
                    aria-hidden="true"
                    title={`Drag to reorder ${c.label} (your view only)`}
                    onDragStart={(e) => {
                      setDragCol(c.name);
                      // dataTransfer is absent under jsdom; guard so the
                      // handler never throws.
                      if (e.dataTransfer) {
                        e.dataTransfer.effectAllowed = "move";
                        // Firefox refuses to start a drag without payload.
                        e.dataTransfer.setData("text/plain", c.name);
                      }
                    }}
                    onDragEnd={() => {
                      setDragCol(null);
                      setOverCol(null);
                    }}
                  >
                    ⠿
                  </span>
                )}
                <span className="arbor-col-title">
                <span className="arbor-col-head">
                  {c.label}
                  {onColumnSettings && (
                    <button
                      type="button"
                      className="arbor-col-settings-open"
                      data-testid={`col-settings-open-${c.name}`}
                      title={`Configure ${c.label}`}
                      aria-label={`Configure ${c.label}`}
                      onClick={() => onColumnSettings(c)}
                    >
                      <GearIcon size={14} />
                    </button>
                  )}
                </span>
                {!preview && isSuggestOnly(c) && <SuggestBadge column={c} />}
                </span>
                {/* Every data column gets its own "+": insert to the right of
                    THIS one. The anchor is always the column itself — on the
                    last column that IS an append, and naming it keeps the
                    promise literal even if the sheet gained a column since
                    this render. */}
                {createColumn && !ghost && (
                  <button
                    type="button"
                    className="arbor-ghost-hover"
                    // Keyed on `field`, not the column id: the id is a random
                    // server autoname, so an e2e that just created a column
                    // could not address its "+". The field key is stable, unique
                    // within the sheet, and derived from the label.
                    data-testid={`ghost-col-open-${c.field}`}
                    title={`Insert column to the right of ${c.label}`}
                    aria-label={`Insert column to the right of ${c.label}`}
                    onClick={() => openGhost(c.name, i + 1)}
                  >
                    +
                  </button>
                )}
              </th>
            </Fragment>
          ))}
          {ghostIndex === dataColumns.length && ghostHead}
          <th className="arbor-fill-head" data-testid="col-fill" aria-hidden="true" />
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <TreeRow
            key={row.node.name}
            row={row}
            columns={columns}
            labelColumn={labelColumn}
            collapsed={collapsed.has(row.node.name)}
            pendingCell={pendingCell}
            pendingTitle={pendingTitle}
            pendingCount={pendingCount}
            draftCell={draftCell}
            commentSummary={commentSummary}
            onOpenComments={onOpenComments}
            onOpenPending={onOpenPending}
            columnWidths={layout.data}
            pendingMove={isPendingMove(row.node.name)}
            onToggle={onToggle}
            onCommitCell={onCommitCell}
            onDragStart={(n) => {
              dragged.current = n;
            }}
            onDragOverRow={handleDragOver}
            onDragEnd={clearDropHint}
            dropPosition={dropHint?.node === row.node.name ? dropHint.pos : null}
            onDrop={handleDrop}
            // Preview is READ-ONLY: withhold every mutating affordance (the drag
            // handle, the +sibling/+child/edit/delete cluster). Chevron toggle +
            // proposed-value styling + the moved tag are what preview keeps.
            onAddChild={preview ? undefined : onAddChild}
            onAddSibling={preview ? undefined : onAddSibling}
            onEdit={preview ? undefined : onEdit}
            onDelete={preview ? undefined : onDeleteNode}
            editSignal={editingNode === row.node.name ? editSignal : undefined}
            preview={preview}
            proposedCell={proposedCell}
            moved={preview ? movedNode?.(row.node.name) : undefined}
            ghostPadIndex={ghostIndex}
          />
        ))}
      </tbody>
    </table>
    {rows.length === 0 && (
      <div className="arbor-empty" data-testid="empty-state">
        {emptyState ?? "No nodes yet."}
      </div>
    )}
   </div>
   </>
  );
}

const GHOST_WIDTH = 180;

// Header tag on a column the viewer can only suggest on. Width is reserved by
// lib/layout (SUGGEST_BADGE) whether or not it shows, so modes share geometry.
function SuggestBadge({ column }: { column: SnapshotColumn }): JSX.Element {
  const approval = approvalText(column);
  const all = approversOf(column);
  return (
    <span
      className="arbor-col-suggest"
      data-testid={`col-suggest-${column.field}`}
      title={
        approval
          ? `Your changes here become suggestions. ${approval}` +
            (all.length > 2 ? ` (${all.join(", ")}).` : ".")
          : "Your changes here become suggestions."
      }
    >
      <PencilIcon size={10} />
      suggest
    </span>
  );
}
