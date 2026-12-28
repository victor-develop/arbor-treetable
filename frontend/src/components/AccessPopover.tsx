// The toolbar's "You edit X of Y columns" popover: what the viewer changes
// directly vs. what becomes a suggestion (and who approves it), a legend for
// the grid's cell states, and the existing request-a-role control.

import type { RoleView, Snapshot, SnapshotColumn, SnapshotNode } from "../api";
import type { AccessSummary } from "../lib/access";
import { RequestRoleControl } from "./RequestRoleControl";

function names(cols: SnapshotColumn[]): string {
  return cols.map((c) => c.label).join(", ");
}

function nodeName(n: SnapshotNode): string {
  const l = n.label;
  return (Array.isArray(l) ? l.join(", ") : l) || "Untitled";
}

export function AccessPopover({
  snap,
  summary,
  roles,
  onApplyRole,
}: {
  snap: Snapshot;
  summary: AccessSummary;
  roles: RoleView[];
  onApplyRole: (params: Record<string, unknown>) => void;
}): JSX.Element {
  const { editable, suggest, readOnly, ownsSheet, branchRoots, structuralOwner } = summary;
  return (
    <div className="arbor-access-pop" data-testid="access-popover">
      <header className="arbor-access-head">
        <strong>Your access on this sheet</strong>
        {snap.actor && <span className="arbor-access-who">{snap.actor}</span>}
      </header>
      <section className="arbor-access-sec" data-testid="access-edit">
        <h4 className="is-edit">You can edit</h4>
        {editable.length > 0 ? (
          <p>
            {editable.length === snap.columns.length ? "Every column" : <>Columns <b>{names(editable)}</b></>}
          </p>
        ) : (
          <p className="arbor-access-none">No columns directly</p>
        )}
        {ownsSheet ? (
          <p>Add, move and delete any row (you own the sheet)</p>
        ) : branchRoots.length > 0 ? (
          <p>
            Add, move and delete rows under <b>{branchRoots.map(nodeName).join(", ")}</b>
          </p>
        ) : null}
      </section>
      {(suggest.length > 0 || !ownsSheet) && (
        <section className="arbor-access-sec" data-testid="access-suggest">
          <h4 className="is-suggest">You can suggest</h4>
          {suggest.map((g) => (
            <p key={g.approver}>
              <b>{names(g.columns)}</b> → {g.approver} approves
            </p>
          ))}
          {!ownsSheet && (
            <p>
              New top-level rows and columns → {structuralOwner} (sheet owner)
            </p>
          )}
        </section>
      )}
      {readOnly.length > 0 && (
        <section className="arbor-access-sec" data-testid="access-readonly">
          <h4>Read-only</h4>
          <p>{names(readOnly)}</p>
        </section>
      )}
      <ul className="arbor-access-legend" data-testid="access-legend" aria-label="Cell legend">
        <li>
          <span className="arbor-swatch is-suggest" aria-hidden="true" />
          Suggest-only cell (on hover)
        </li>
        <li>
          <span className="arbor-swatch is-pending" aria-hidden="true" />
          Has a pending change request
        </li>
        <li>
          <span className="arbor-swatch is-draft" aria-hidden="true" />
          Your unsent suggestion (draft)
        </li>
      </ul>
      <div className="arbor-access-role" data-testid="access-role">
        <RequestRoleControl roles={roles} onApply={onApplyRole} />
      </div>
    </div>
  );
}
