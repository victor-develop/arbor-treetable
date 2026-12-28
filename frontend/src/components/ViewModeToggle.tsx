// A tiny segmented control toggling the sheet between "Live" (today's editable
// view) and "Proposed" (a read-only overlay preview). Styled like the existing
// .arbor-density row-height control; aria-pressed marks the active mode.

export type ViewMode = "live" | "proposed";

export function ViewModeToggle({
  mode,
  onChange,
  pendingCount = 0,
}: {
  mode: ViewMode;
  onChange: (mode: ViewMode) => void;
  // Pending changes the Proposed preview would apply; hidden when 0.
  pendingCount?: number;
}): JSX.Element {
  return (
    <div
      className="arbor-view-mode"
      role="group"
      aria-label="View mode"
      data-testid="view-mode-toggle"
    >
      <button
        type="button"
        aria-pressed={mode === "live"}
        data-testid="view-mode-live"
        title="Live — current values. You can edit here."
        onClick={() => onChange("live")}
      >
        Live
      </button>
      <button
        type="button"
        aria-pressed={mode === "proposed"}
        data-testid="view-mode-proposed"
        title="Proposed — read-only preview with every pending change applied"
        onClick={() => onChange("proposed")}
      >
        Proposed
        {pendingCount > 0 && (
          <span className="arbor-soft-badge" data-testid="view-mode-pending">
            {pendingCount}
          </span>
        )}
      </button>
    </div>
  );
}
