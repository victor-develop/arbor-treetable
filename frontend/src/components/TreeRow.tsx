// One tree row: indentation by depth, expand/collapse chevron for groups (a
// disabled spacer for leaves to preserve alignment, WEB_UI-003), the label cell
// (resolved from the is_label column value, WEB_UI-002), and one Cell per
// column. Drag/drop reports a (position) to the parent which computes moveNode.

import { Fragment, useState } from "react";
import type { CellCommentSummary, Snapshot, SnapshotColumn, SnapshotNode } from "../api";
import type { DropPosition, TreeRow as Row } from "../lib/tree";
import { Cell } from "./cells/Cell";
import { CornerDownRightIcon, GripVerticalIcon, PencilIcon, PlusIcon, TrashIcon } from "./icons";
import { INDENT, isSuggestOnly } from "../lib/layout";

export function TreeRow({
  row,
  columns,
  labelColumn,
  collapsed,
  pendingCell,
  pendingTitle,
  pendingCount,
  draftCell,
  commentSummary,
  onOpenComments,
  onOpenPending,
  columnWidths,
  pendingMove,
  onToggle,
  onCommitCell,
  onDragStart,
  onDragOverRow,
  onDragEnd,
  dropPosition,
  onDrop,
  onAddChild,
  ghostPadIndex,
  onAddSibling,
  onEdit,
  onDelete,
  editSignal,
  preview,
  proposedCell,
  moved,
}: {
  row: Row;
  columns: SnapshotColumn[];
  labelColumn: string | null;
  collapsed: boolean;
  pendingCell: (node: string, column: string) => boolean;
  pendingTitle?: (node: string, column: string) => string | undefined;
  pendingCount?: (node: string, column: string) => number;
  // Draft flow — does this cell carry an unsubmitted local draft?
  draftCell?: (node: string, column: string) => boolean;
  // Per-cell comment summary + drawer opener, threaded down to each Cell glyph.
  commentSummary?: (node: string, column: string) => CellCommentSummary | undefined;
  onOpenComments?: (node: string, column: string) => void;
  // Review the pending change request(s) on a cell (the amber dot).
  onOpenPending?: (node: string, column: string) => void;
  // Rendered width of each data column (same order as the data columns).
  columnWidths?: number[];
  // Proposed-view READ-ONLY preview: hide the drag handle + the per-row action
  // cluster, and render Cells static. Chevron expand/collapse still works.
  preview?: boolean;
  // In preview, does this (node, column) cell carry a proposed value?
  proposedCell?: (node: string, column: string) => boolean;
  // In preview, was this node relocated by an open move CR? Renders a small
  // "moved · proposed" tag on the row.
  moved?: boolean;
  pendingMove: boolean;
  // External edit signal for THIS row's label cell — bumped by the parent when
  // the edit-pencil is clicked for this node, opening its inline label editor.
  editSignal?: number;
  onToggle: (node: string) => void;
  onCommitCell: (node: SnapshotNode, column: SnapshotColumn, value: unknown) => void;
  onDragStart: (node: SnapshotNode) => void;
  // Report the live drop position as a drag hovers this row (before/inside/after)
  // so the parent can render a drop indicator on the destination row.
  onDragOverRow?: (target: SnapshotNode, position: DropPosition) => void;
  // Fired when a drag gesture ends (drop or cancel) so the parent clears the hint.
  onDragEnd?: () => void;
  // Where a hovering drag would land on THIS row (drives the drop-line / drop-into
  // highlight); null when no drag is over this row.
  dropPosition?: DropPosition | null;
  onDrop: (target: SnapshotNode, position: DropPosition) => void;
  // Add a child under this node. Optional; rendered for EVERYONE when supplied
  // (a non-owner click files a CR, same as "Suggest column") — NOT gated on
  // can_change_structure, unlike delete.
  onAddChild?: (node: SnapshotNode) => void;
  // Where the table's ghost-column editor is open, as an index AMONG THE DATA
  // COLUMNS: the row grows one empty pad cell at that slot so the body stays
  // aligned with the transient header (which the table splices in at the same
  // index). null while no editor is open — nothing is reserved when idle.
  ghostPadIndex?: number | null;
  // Add a SIBLING of this node (a new node under the same parent). Optional;
  // rendered for EVERYONE when supplied (a non-owner click files a CR), exactly
  // like add-child — NOT gated on can_change_structure.
  onAddSibling?: (node: SnapshotNode) => void;
  // Put this node's LABEL cell into inline edit. Optional; rendered for EVERYONE
  // when supplied (a non-owner's commit files a CR, like any cell edit) — NOT
  // gated on can_change_structure.
  onEdit?: (node: SnapshotNode) => void;
  // Delete this node (two-step confirm). Optional; rendered only when supplied
  // AND the viewer holds structural authority over the node.
  onDelete?: (node: SnapshotNode) => void;
}): JSX.Element {
  const { node, depth, hasChildren } = row;
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Determine drop position from cursor offset within the row's height.
  const positionFromEvent = (e: React.DragEvent<HTMLTableRowElement>): DropPosition => {
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const third = rect.height / 3;
    if (y < third) return "before";
    if (y > rect.height - third) return "after";
    // Middle band re-parents (drop INTO the row), making it a parent even when it
    // is currently a leaf; the top/bottom thirds reorder as siblings.
    return "inside";
  };

  const labelCol = labelColumn ? columns.find((c) => c.name === labelColumn) : undefined;
  const labelText = labelColumn ? renderLabel(node, labelColumn) || "Untitled" : node.name;
  // Same filter (and therefore the same indexing) the table's header uses, so
  // `ghostPadIndex` refers to the identical slot in both.
  const dataColumns = columns.filter((c) => !c.is_label);

  return (
    <tr
      className="arbor-row"
      data-testid={`row-${node.name}`}
      data-depth={depth}
      data-pending-move={pendingMove ? "true" : undefined}
      data-pending-delete={confirmDelete ? "true" : undefined}
      data-moved={moved ? "true" : undefined}
      data-drop={preview ? undefined : (dropPosition ?? undefined)}
      // Preview is read-only: no drag targeting either (no drop, no drag-over).
      onDragOver={
        preview
          ? undefined
          : (e) => {
              e.preventDefault();
              onDragOverRow?.(node, positionFromEvent(e));
            }
      }
      onDrop={
        preview
          ? undefined
          : (e) => {
              e.preventDefault();
              onDrop(node, positionFromEvent(e));
            }
      }
    >
      <td className="arbor-label-cell">
        {/* Inner flex wrapper carries the horizontal layout. The <td> itself stays
            a plain (sticky) table-cell so it STRETCHES to the full row height — a
            flex <td> collapses to content height, leaving a gap through which a
            horizontally-scrolled column bleeds under the frozen column. */}
        <div className="arbor-label-inner">
        {/* Explicit drag handle: ONLY this grip starts a reorder, so a plain
            single click on a cell edits without fighting row drag. The row stays
            the drop target (onDragOver/onDrop above) but is no longer draggable
            itself. Hover-revealed like the action cluster; keyboard-focusable.
            Withheld entirely in the read-only Proposed preview. */}
        {preview ? (
          // Same footprint as the handle so Proposed keeps Live's indentation.
          <span className="arbor-drag-handle is-placeholder" aria-hidden="true" />
        ) : (
          <span
            className="arbor-drag-handle"
            data-testid={`drag-handle-${node.name}`}
            draggable
            role="button"
            tabIndex={0}
            aria-label={`Drag to reorder ${labelText}`}
            title="Drag to reorder"
            onDragStart={(e) => {
              e.stopPropagation();
              onDragStart(node);
            }}
            onDragEnd={() => onDragEnd?.()}
          >
            <GripVerticalIcon size={14} />
          </span>
        )}
        <span style={{ width: depth * INDENT }} className="arbor-indent" />
        {hasChildren ? (
          <button
            type="button"
            className="arbor-chevron"
            data-testid={`chevron-${node.name}`}
            aria-label={collapsed ? "Expand" : "Collapse"}
            aria-expanded={!collapsed}
            onClick={() => onToggle(node.name)}
          >
            {collapsed ? "▶" : "▼"}
          </button>
        ) : (
          <span className="arbor-chevron-spacer" data-testid={`spacer-${node.name}`} />
        )}
        {labelCol ? (
          <span className="arbor-label" data-testid={`label-${node.name}`}>
            <Cell
              column={labelCol}
              value={node.values[labelCol.name]}
              pending={pendingCell(node.name, labelCol.name)}
              pendingTitle={pendingTitle?.(node.name, labelCol.name)}
              pendingCount={pendingCount?.(node.name, labelCol.name)}
              draft={draftCell?.(node.name, labelCol.name)}
              preview={preview}
              proposed={preview ? proposedCell?.(node.name, labelCol.name) : undefined}
              placeholder="Untitled"
              startEditing={editSignal}
              comments={commentSummary?.(node.name, labelCol.name)}
              onOpenComments={
                onOpenComments ? () => onOpenComments(node.name, labelCol.name) : undefined
              }
              onOpenPending={
                onOpenPending ? () => onOpenPending(node.name, labelCol.name) : undefined
              }
              onCommit={(v) => onCommitCell(node, labelCol, v)}
            />
          </span>
        ) : (
          <span data-testid={`label-${node.name}`}>{labelText}</span>
        )}
        {/* Proposed preview: a small tag marking rows relocated by an open move
            CR, so the hypothetical reparent reads clearly against the live tree. */}
        {moved && (
          <span className="arbor-moved-tag" data-testid={`moved-${node.name}`} title="Relocated by an open move suggestion">
            moved · proposed
          </span>
        )}
        {/* Per-row action cluster lives INSIDE the frozen-left label cell so it
            is always reachable with zero horizontal scroll (the trailing actions
            column sat ~2184px off-screen). Right-aligned (margin-left:auto),
            hover/focus-revealed, with an opaque backdrop so it reads cleanly over
            the label. Order: +sibling, +child, edit, delete. */}
        {!preview && (onAddSibling || onAddChild || onEdit || onDelete) && (
          <span className="arbor-row-actions">
            {onAddSibling && (
              <button
                type="button"
                className="arbor-row-add"
                data-testid={`add-sibling-${node.name}`}
                title="Add sibling"
                aria-label={`Add sibling of ${labelText}`}
                onClick={() => onAddSibling(node)}
              >
                <PlusIcon size={14} />
              </button>
            )}
            {onAddChild && (
              <button
                type="button"
                className="arbor-row-add"
                data-testid={`add-child-${node.name}`}
                title="Add child"
                aria-label={`Add child under ${labelText}`}
                onClick={() => onAddChild(node)}
              >
                <CornerDownRightIcon size={14} />
              </button>
            )}
            {onEdit && (
              <button
                type="button"
                className="arbor-row-edit"
                data-testid={`edit-node-${node.name}`}
                title="Edit name"
                aria-label={`Edit ${labelText}`}
                onClick={() => onEdit(node)}
              >
                <PencilIcon size={14} />
              </button>
            )}
            {onDelete &&
              node.can_change_structure &&
              (!confirmDelete ? (
                <button
                  type="button"
                  className="arbor-row-delete"
                  data-testid={`delete-node-${node.name}`}
                  title="Delete node"
                  aria-label={`Delete ${labelText}`}
                  onClick={() => setConfirmDelete(true)}
                >
                  <TrashIcon size={14} />
                </button>
              ) : (
                <span className="arbor-row-confirm">
                  <span className="arbor-row-confirm-label">Delete {labelText}?</span>
                  <button
                    type="button"
                    className="arbor-row-delete-confirm"
                    data-testid={`delete-node-confirm-${node.name}`}
                    onClick={() => {
                      setConfirmDelete(false);
                      onDelete(node);
                    }}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    className="arbor-row-delete-cancel"
                    aria-label="Cancel delete"
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel
                  </button>
                </span>
              ))}
          </span>
        )}
        </div>
      </td>
      {dataColumns.map((c, i) => {
          const v = node.values[c.name];
          const isSplit =
            c.type === "single-select-split" || c.type === "multi-select-split";
          const empty = v == null || (Array.isArray(v) && v.length === 0);
          // Aggregate/parent rows don't carry a single per-node status; show a
          // quiet placeholder instead of an empty toggle so the column stays calm
          // and the parent-vs-leaf hierarchy reads clearly.
          const placeholder = hasChildren && isSplit && empty;
          const isPending = !preview && pendingCell(node.name, c.name);
          const isDraft = !preview && !!draftCell?.(node.name, c.name);
          const suggestOnly = !preview && !placeholder && isSuggestOnly(c);
          const tdClass = [
            "arbor-data-cell",
            c.type === "number" ? "is-numeric" : "",
            isPending ? "is-pending" : "",
            isDraft ? "is-draft" : "",
            suggestOnly ? "is-suggest" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <Fragment key={c.name}>
            {ghostPadIndex === i && <td className="arbor-ghost-cell" />}
            <td className={tdClass} data-column={c.name}>
              {placeholder ? (
                <span className="arbor-cell-empty" aria-hidden />
              ) : (
                <Cell
                  column={c}
                  value={v}
                  pending={pendingCell(node.name, c.name)}
                  pendingTitle={pendingTitle?.(node.name, c.name)}
                  pendingCount={pendingCount?.(node.name, c.name)}
                  draft={draftCell?.(node.name, c.name)}
                  preview={preview}
                  proposed={preview ? proposedCell?.(node.name, c.name) : undefined}
                  comments={commentSummary?.(node.name, c.name)}
                  onOpenComments={
                    onOpenComments ? () => onOpenComments(node.name, c.name) : undefined
                  }
                  onOpenPending={onOpenPending ? () => onOpenPending(node.name, c.name) : undefined}
                  width={columnWidths?.[i]}
                  onCommit={(val) => onCommitCell(node, c, val)}
                />
              )}
            </td>
            </Fragment>
          );
        })}
      {ghostPadIndex === dataColumns.length && <td className="arbor-ghost-cell" />}
      <td className="arbor-fill-cell" aria-hidden="true" />
    </tr>
  );
}

function renderLabel(node: SnapshotNode, labelColumn: string): string {
  const v = node.values[labelColumn] ?? node.label;
  if (v == null) return "";
  return Array.isArray(v) ? v.join(", ") : String(v);
}

// Re-export so a caller importing the row need not also import the snapshot type.
export type { Snapshot };
