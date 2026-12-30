# Changelog

## 0.5.1 — 2026-12-30

No functional changes; the code is identical to 0.5.0 apart from the edits below.

- Removed a personal work email and company / private-repository names from
  tests, a docstring and the design notes. The webhook bench tests read the demo
  admin from `ARBOR_DEMO_ADMIN` (default `admin@example.com`), like the demo seed.
- The repository history was rewritten to remove the same strings from earlier
  commits, so commit hashes changed. If you cloned before this release, re-clone
  (or `git fetch` and reset your branches onto the new `main`). The 0.5.0 release
  was withdrawn and is replaced by this one.

## 0.5.0 — 2026-12-29

A redesign of the sheet page, plus fixes found while using it.

### Added
- **Presence:** the app bar shows who else has the sheet open (initials, up to
  three plus "+N"; you are never shown). Standalone adapter only, over the
  existing SSE channel; the push carries no names, the client fetches the list
  from `arbor.sheet_viewers`, which is gated like the sheet snapshot.
- **Side panel:** Requests (change requests with bulk approve/reject,
  notifications, delegations), Activity, Agent and Comments live in one
  right-hand panel, opened from the toolbar, a cell's comment icon, or a pending
  cell's dot (which jumps to that request).
- **Access popover:** "You edit X of Y columns" explains what you can change
  directly, what becomes a suggestion and who approves it, with a legend and a
  way to request a role.
- The snapshot carries `sheet.title` and, per column, `approvers` (the owner
  plus every editor, roles expanded).

### Changed
- **App bar + one toolbar** replace the old header: breadcrumb, title, Table /
  Dashboard tabs, Watch, Inbox and a ⋯ menu for Settings, Import / export,
  Roles, Agent tokens and Act as. View and Saved views are popovers that never
  overlap.
- **Select columns** show the chosen value as a colored pill; click for a
  dropdown (keyboard, filter, groups, multi-select checkboxes).
- **Columns size to their content** (Item to its longest label, text to its
  widest value, select to its widest option); nothing stretches to fill.
- **Proposed** mode keeps exactly the Live layout, hides every write, and turns
  the toolbar into a read-only banner.
- Suggest-only columns carry a "suggest" tag, pending cells are amber, your
  unsent drafts are purple with a "Review & send" bar.
- Unnamed rows read "Untitled"; sheets created without a name show
  "Untitled sheet" with their id; empty sheets get a starting card.
- Save / suggestion notices float over the grid and dismiss themselves (errors
  stay until closed); "View request" replaces the raw request id.

### Fixed
- Drag-to-reorder rows now persists sibling order on the standalone adapter
  (it used to report success and keep the old order). Existing databases get the
  new `nodes.idx` column on startup.
- Suggestions and comments made with a column's field key (which `updateCell` /
  `addComment` accept) are stored by column id and shown everywhere; rows already
  stored by field key are found too. Read access is unchanged.
- The "who approves" hint used the column owner only; it now uses the real
  approver list.
