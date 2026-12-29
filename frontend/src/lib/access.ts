// What the viewer can do on a sheet, read purely from the snapshot's ACL hints
// (can_edit / editable / can_change_structure / structural_owner) — never
// re-derived. Feeds the toolbar's "You edit X of Y columns" popover.

import type { Snapshot, SnapshotColumn, SnapshotNode } from "../api";

export type AccessSummary = {
  label: string;
  ownsSheet: boolean;
  editable: SnapshotColumn[];
  // Suggest-only columns grouped by who approves them ("Maya approves").
  suggest: { approval: string; columns: SnapshotColumn[] }[];
  readOnly: SnapshotColumn[];
  // Rows whose structure (add / move / delete beneath) the viewer controls:
  // the topmost such nodes. Empty when they own the whole sheet or nothing.
  branchRoots: SnapshotNode[];
  structuralOwner: string;
};

// Who may approve a suggestion on this column: the server's list when it sent
// one, else just the owner.
export function approversOf(c: SnapshotColumn): string[] {
  if (c.approvers && c.approvers.length) return c.approvers;
  return c.column_owner ? [c.column_owner] : [];
}

// "Maya approves" / "Maya or Leo approve" / "Maya or 2 others approve" — the
// owner (who the suggestion is routed to) first. Null when nobody is known.
export function approvalText(c: SnapshotColumn): string | null {
  const all = approversOf(c);
  if (!all.length) return null;
  const first = c.column_owner && all.includes(c.column_owner) ? c.column_owner : all[0];
  const others = all.filter((a) => a !== first);
  if (!others.length) return `${first} approves`;
  if (others.length === 1) return `${first} or ${others[0]} approve`;
  return `${first} or ${others.length} others approve`;
}

export function accessSummary(snap: Snapshot): AccessSummary {
  const cols = snap.columns;
  const editable = cols.filter((c) => c.can_edit);
  const readOnly = cols.filter((c) => !c.can_edit && c.editable === false);
  const byApproval = new Map<string, SnapshotColumn[]>();
  for (const c of cols) {
    if (c.can_edit || c.editable === false) continue;
    const text = approvalText(c) ?? "the column owner approves";
    byApproval.set(text, [...(byApproval.get(text) ?? []), c]);
  }
  const structuralOwner = snap.sheet.structural_owner;
  const ownsSheet = snap.actor != null && snap.actor === structuralOwner;
  const owned = new Set(snap.nodes.filter((n) => n.can_change_structure).map((n) => n.name));
  const branchRoots = ownsSheet
    ? []
    : snap.nodes.filter((n) => owned.has(n.name) && !(n.parent && owned.has(n.parent)));
  // The Item (label) column is the row name, not a data column: leave it out
  // of the count so "3 of 6" matches the headers people see as data.
  const dataCols = cols.filter((c) => !c.is_label);
  const dataEditable = dataCols.filter((c) => c.can_edit).length;
  const label =
    ownsSheet && editable.length === cols.length
      ? "You own this sheet"
      : `You edit ${dataEditable} of ${dataCols.length} ${dataCols.length === 1 ? "column" : "columns"}`;
  return {
    label,
    ownsSheet,
    editable,
    suggest: Array.from(byApproval, ([approval, columns]) => ({ approval, columns })),
    readOnly,
    branchRoots,
    structuralOwner,
  };
}
