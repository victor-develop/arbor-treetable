// Draft flow — the floating "N drafts · Review & send" bar. Shown ONLY while a
// non-owner has >=1 unsubmitted cell draft (owners commit directly and never
// see it). Clicking it opens the DraftReviewModal. It owns zero mutation logic:
// a thin signifier that the actor has staged-but-unsent changes, plus the entry
// point to review/submit them. The shell gates its mount on draftCount > 0, but
// the component self-guards too (returns null at 0) so it can never render empty.

export function DraftReviewBar({
  count,
  approvers = [],
  onReview,
}: {
  // How many cell drafts are staged (draftCount from useSheet).
  count: number;
  // Who the drafts go to once sent (resolved column owners), if known.
  approvers?: string[];
  // Open the DraftReviewModal.
  onReview: () => void;
}): JSX.Element | null {
  if (count <= 0) return null;
  const noun = count === 1 ? "draft" : "drafts";
  return (
    <div className="arbor-draft-bar" data-testid="draft-bar" role="status">
      <span className="arbor-draft-bar-dot" aria-hidden="true" />
      <span className="arbor-draft-bar-label" data-testid="draft-bar-count">
        {count} {noun}
      </span>
      {approvers.length > 0 && (
        <span className="arbor-draft-bar-to" data-testid="draft-bar-to">
          · to {approvers.join(", ")}
        </span>
      )}
      <button
        type="button"
        className="arbor-draft-bar-review"
        data-testid="draft-bar-review"
        onClick={onReview}
      >
        Review &amp; send
      </button>
    </div>
  );
}
