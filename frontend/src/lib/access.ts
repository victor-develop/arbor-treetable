// What the viewer can do on a sheet, read purely from the snapshot's ACL hints
// (can_edit / editable / can_change_structure / structural_owner) — never
// re-derived. Feeds the toolbar's "You edit X of Y columns" popover.

import type { Snapshot, SnapshotColumn, SnapshotNode } from "../api";

export type AccessSummary = {
  // Toolbar button text.
  label: string;
  ownsSheet: boolean;
  editable: SnapshotColumn[];
  // Suggest-only columns grouped by who approves (the column owner).
  suggest: { approver: string; columns: SnapshotColumn[] }[];
  readOnly: SnapshotColumn[];
  // Rows whose structure (add / move / delete beneath) the viewer controls:
  // the topmost such nodes. Empty when they own the whole sheet or nothing.
  branchRoots: SnapshotNode[];
  structuralOwner: string;
};

export function accessSummary(snap: Snapshot): AccessSummary {
  const cols = snap.columns;
  const editable = cols.filter((c) => c.can_edit);
  const readOnly = cols.filter((c) => !c.can_edit && c.editable === false);
  const byApprover = new Map<string, SnapshotColumn[]>();
  for (const c of cols) {
    if (c.can_edit || c.editable === false) continue;
    const who = c.column_owner || "the column owner";
    byApprover.set(who, [...(byApprover.get(who) ?? []), c]);
  }
  const structuralOwner = snap.sheet.structural_owner;
  const ownsSheet = snap.actor != null && snap.actor === structuralOwner;
  const owned = new Set(snap.nodes.filter((n) => n.can_change_structure).map((n) => n.name));
  const branchRoots = ownsSheet
    ? []
    : snap.nodes.filter((n) => owned.has(n.name) && !(n.parent && owned.has(n.parent)));
  const label =
    ownsSheet && editable.length === cols.length
      ? "You own this sheet"
      : `You edit ${editable.length} of ${cols.length} ${cols.length === 1 ? "column" : "columns"}`;
  return {
    label,
    ownsSheet,
    editable,
    suggest: Array.from(byApprover, ([approver, columns]) => ({ approver, columns })),
    readOnly,
    branchRoots,
    structuralOwner,
  };
}
