// Sheet interaction (phase 2): the right-side panel, permission visuals in the
// grid (suggest badge / hint, pending dot → Requests), the access popover, and
// the Untitled placeholder fix.

import { readFileSync } from "fs";
import { resolve } from "path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "./App";
import { Cell } from "./components/cells/Cell";
import { SidePanel, loadPanelState, savePanelState } from "./components/SidePanel";
import type { ChangeRequestView, Snapshot, SnapshotColumn } from "./api";
import { loginAs, mockClient } from "./test/fixture";

async function renderSheet(snapshot: Snapshot, crs: ChangeRequestView[] = []) {
  const utils = mockClient({ snapshot });
  const client = { ...utils.client, listChangeRequests: async () => crs };
  const r = render(<App client={client} sheetName="S" />);
  await screen.findByTestId("tree-table");
  return { ...utils, ...r };
}

const headOf = (field: string) => screen.getByTestId(`col-head-col:${field}`);

describe("Side panel", () => {
  it("opens from the toolbar, switches tabs, and closes with ✕ and Escape", async () => {
    await renderSheet(loginAs("B"));
    const panel = screen.getByTestId("side-panel");
    expect(panel).toHaveAttribute("role", "complementary");
    expect(panel).not.toBeVisible();

    fireEvent.click(screen.getByTestId("open-requests"));
    expect(panel).toBeVisible();
    expect(screen.getByRole("tablist", { name: "Panel sections" })).toBeInTheDocument();
    expect(screen.getByTestId("side-tab-requests")).toHaveAttribute("aria-selected", "true");
    expect(within(panel).getByTestId("governance-panel")).toBeInTheDocument();
    // No cell picked yet → no Comments tab.
    expect(screen.queryByTestId("side-tab-comments")).toBeNull();

    fireEvent.click(screen.getByTestId("side-tab-activity"));
    expect(panel).toHaveAttribute("data-tab", "activity");
    expect(within(panel).getByTestId("side-body-activity")).toBeVisible();
    expect(within(panel).queryByTestId("governance-panel")).toBeNull();

    fireEvent.click(screen.getByTestId("side-panel-close"));
    expect(panel).not.toBeVisible();

    fireEvent.click(screen.getByTestId("open-agent"));
    expect(panel).toHaveAttribute("data-tab", "agent");
    fireEvent.keyDown(screen.getByTestId("agent-input"), { key: "Escape" });
    expect(panel).not.toBeVisible();
  });

  it("Escape with nothing focused closes it too", async () => {
    await renderSheet(loginAs("B"));
    fireEvent.click(screen.getByTestId("open-requests"));
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("side-panel")).not.toBeVisible();
  });

  it("the tablist supports arrow keys", async () => {
    await renderSheet(loginAs("B"));
    fireEvent.click(screen.getByTestId("open-requests"));
    fireEvent.keyDown(screen.getByTestId("side-tab-requests"), { key: "ArrowRight" });
    expect(screen.getByTestId("side-panel")).toHaveAttribute("data-tab", "activity");
    expect(screen.getByTestId("side-tab-activity")).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId("side-tab-activity"), { key: "End" });
    expect(screen.getByTestId("side-panel")).toHaveAttribute("data-tab", "agent");
  });

  it("remembers the last open tab for the session", async () => {
    const first = await renderSheet(loginAs("B"));
    fireEvent.click(screen.getByTestId("open-requests"));
    fireEvent.click(screen.getByTestId("side-tab-activity"));
    first.unmount();
    expect(loadPanelState()).toEqual({ open: true, tab: "activity" });
    await renderSheet(loginAs("B"));
    expect(screen.getByTestId("side-panel")).toBeVisible();
    expect(screen.getByTestId("side-panel")).toHaveAttribute("data-tab", "activity");
  });

  it("never restores the Comments tab (it needs a cell)", () => {
    savePanelState(true, "comments");
    expect(loadPanelState()).toEqual({ open: true, tab: "requests" });
  });

  it("keeps the agent body mounted while another tab shows", () => {
    render(
      <SidePanel
        open
        tab="requests"
        onTabChange={() => {}}
        onClose={() => {}}
        requestCount={2}
        requests={<p>reqs</p>}
        activity={<p>act</p>}
        agent={<p data-testid="agent-probe">agent</p>}
        comments={null}
      />,
    );
    expect(screen.getByTestId("agent-probe")).toBeInTheDocument();
    expect(screen.getByTestId("agent-probe")).not.toBeVisible();
    expect(screen.queryByText("act")).toBeNull();
    expect(screen.getByTestId("side-tab-requests")).toHaveTextContent("Requests2");
  });

  it("a cell's comment affordance opens the Comments tab for that cell", async () => {
    const snap = loginAs("B");
    snap.nodes = snap.nodes.map((n) =>
      n.name === "X" ? { ...n, comments: { "col:notes": { open: 1, resolved: 0, unread: 0 } } } : n,
    );
    const listCalls: string[] = [];
    const { client } = mockClient({ snapshot: snap });
    render(
      <App
        client={{
          ...client,
          listCellComments: async (_s, node, column) => {
            listCalls.push(`${node}/${column}`);
            return [];
          },
        }}
        sheetName="S"
      />,
    );
    await screen.findByTestId("tree-table");
    const notes = screen.getByTestId("row-X").querySelector('[data-column="col:notes"]') as HTMLElement;
    fireEvent.click(within(notes).getByTestId("comment-glyph"));
    const panel = screen.getByTestId("side-panel");
    expect(panel).toBeVisible();
    expect(panel).toHaveAttribute("data-tab", "comments");
    const drawer = within(panel).getByTestId("comment-drawer");
    expect(drawer).toHaveTextContent("Task X");
    expect(drawer).toHaveTextContent("Notes");
    await waitFor(() => expect(listCalls).toEqual(["X/col:notes"]));
    // Closing the panel drops the Comments tab.
    fireEvent.click(screen.getByTestId("side-panel-close"));
    fireEvent.click(screen.getByTestId("open-requests"));
    expect(screen.queryByTestId("side-tab-comments")).toBeNull();
  });
});

describe("Pending change requests in the grid", () => {
  const cr: ChangeRequestView = {
    name: "CR-9",
    requester: "E",
    resolved_approver: "C",
    status: "proposed",
    target_kind: "cell",
    operation: "update",
    payload: { node: "X", column: "col:budget", value: 2000 },
    viewer_is_approver: true,
  };
  const pendingSnap = () => {
    const snap = loginAs("C");
    snap.nodes = snap.nodes.map((n) =>
      n.name === "X"
        ? { ...n, pending: { "col:budget": [{ change_request: "CR-9", requester: "E", value: 2000 }] } }
        : n,
    );
    return snap;
  };

  it("marks the cell amber with a count dot; the dot opens Requests focused on that CR", async () => {
    await renderSheet(pendingSnap(), [cr]);
    const td = screen.getByTestId("row-X").querySelector('[data-column="col:budget"]') as HTMLElement;
    expect(td).toHaveClass("is-pending");
    const dot = within(td).getByTestId("pending-marker");
    expect(dot.tagName).toBe("BUTTON");
    fireEvent.click(dot);
    // The dot does not open the cell editor…
    expect(screen.queryByTestId("cell-input")).toBeNull();
    // …it opens the Requests tab with the CR highlighted, approvable in place.
    const panel = screen.getByTestId("side-panel");
    expect(panel).toBeVisible();
    expect(panel).toHaveAttribute("data-tab", "requests");
    const card = await within(panel).findByTestId("cr-panel-CR-9");
    expect(card).toHaveAttribute("data-focused", "true");
    expect(within(card).getByTestId("cr-approve")).toBeInTheDocument();
    // CR cards read with names, not raw ids.
    expect(within(card).getByTestId("cr-rowsummary-CR-9")).toHaveTextContent("Task X · Budget → 2000");
  });

  it("the toolbar Requests button shows the open count", async () => {
    await renderSheet(pendingSnap(), [cr]);
    await waitFor(() => expect(screen.getByTestId("open-requests")).toHaveTextContent("Requests1"));
  });
});

describe("Suggest-only visuals", () => {
  it("non-editable columns carry a 'suggest' header badge naming the owner; editable ones don't", async () => {
    // B edits name/notes/status; budget + tags (owner C) are suggest-only.
    await renderSheet(loginAs("B"));
    const badge = within(headOf("budget")).getByTestId("col-suggest-budget");
    expect(badge).toHaveTextContent("suggest");
    expect(badge).toHaveAttribute("title", expect.stringContaining("C approves"));
    expect(within(headOf("tags")).getByTestId("col-suggest-tags")).toBeInTheDocument();
    expect(within(headOf("notes")).queryByTestId("col-suggest-notes")).toBeNull();
    expect(within(headOf("status")).queryByTestId("col-suggest-status")).toBeNull();
    // The badge sits outside the label text.
    expect(headOf("budget").querySelector(".arbor-col-head")!.textContent).toBe("Budget");
  });

  it("no badges in the read-only Proposed preview", async () => {
    await renderSheet(loginAs("B"));
    fireEvent.click(screen.getByTestId("view-mode-proposed"));
    expect(screen.queryByTestId("col-suggest-budget")).toBeNull();
  });

  it("suggest-only cells get the hover hint and say who approves while editing", async () => {
    await renderSheet(loginAs("B"));
    const td = screen.getByTestId("row-X").querySelector('[data-column="col:budget"]') as HTMLElement;
    expect(td).toHaveClass("is-suggest");
    expect(within(td).getByText("Suggest")).toHaveClass("arbor-suggest-hint");
    fireEvent.click(within(td).getByTestId("cell"));
    expect(within(td).getByTestId("suggest-caption")).toHaveTextContent("C approves");
    // An editable cell has neither.
    const notes = screen.getByTestId("row-X").querySelector('[data-column="col:notes"]') as HTMLElement;
    expect(notes).not.toHaveClass("is-suggest");
    expect(notes.querySelector(".arbor-suggest-hint")).toBeNull();
  });

  it("falls back to a generic caption when the column has no owner on record", () => {
    const c: SnapshotColumn = {
      name: "c",
      field: "c",
      label: "C",
      type: "text",
      is_label: false,
      column_owner: "",
      editors: [],
      can_edit: false,
    };
    render(<Cell column={c} value="v" onCommit={() => {}} />);
    fireEvent.click(screen.getByTestId("cell"));
    expect(screen.getByTestId("suggest-caption")).toHaveTextContent("Your change will be sent as a suggestion");
  });

  it("a select cell in Proposed renders static pills", () => {
    const c: SnapshotColumn = {
      name: "s",
      field: "s",
      label: "Status",
      type: "single-select-split",
      is_label: false,
      column_owner: "o",
      editors: [],
      can_edit: true,
      options: { groups: [{ label: "", options: ["Done", "Blocked"] }] },
    };
    render(<Cell column={c} value={["Done"]} preview onCommit={() => {}} />);
    expect(screen.getByTestId("pill-Done")).toHaveAttribute("data-tone", "green");
    expect(screen.queryByTestId("select-trigger")).toBeNull();
  });
});

describe("Access popover", () => {
  it("'You edit X of Y columns' explains edit vs suggest, has the legend and the role request", async () => {
    const utils = mockClient({ snapshot: loginAs("B") });
    const roles = [
      {
        role: "budget-editor",
        label: "Budget editor",
        applicable: true,
        active: true,
        viewer_holds: false,
        viewer_has_open_application: false,
      },
    ];
    render(<App client={{ ...utils.client, listRoles: async () => roles }} sheetName="S" />);
    await screen.findByTestId("tree-table");
    const trigger = within(screen.getByTestId("access-disclosure")).getByText("You edit 3 of 5 columns");
    fireEvent.click(trigger);
    const pop = screen.getByTestId("access-popover");
    expect(within(pop).getByTestId("access-edit")).toHaveTextContent("Name, Status, Notes");
    expect(within(pop).getByTestId("access-suggest")).toHaveTextContent("Budget, Tags → C approves");
    expect(within(pop).getByTestId("access-suggest")).toHaveTextContent("New top-level rows and columns → A (sheet owner)");
    expect(within(pop).getByTestId("access-legend")).toHaveTextContent("Has a pending change request");
    expect(within(pop).getByTestId("access-legend")).toHaveTextContent("Your unsent suggestion (draft)");
    expect(await within(pop).findByTestId("request-role-control")).toBeInTheDocument();
  });

  it("the structural owner who edits every column sees 'You own this sheet'", async () => {
    const snap = loginAs("A");
    snap.columns = snap.columns.map((c) => ({ ...c, can_edit: true }));
    await renderSheet(snap);
    expect(screen.getByTestId("access-disclosure")).toHaveTextContent("You own this sheet");
  });
});

describe("Untitled placeholder", () => {
  it("is padded so its italic last glyph isn't clipped", async () => {
    const snap = loginAs("B");
    snap.nodes = snap.nodes.map((n) => (n.name === "X" ? { ...n, label: null, values: {} } : n));
    await renderSheet(snap);
    const ph = within(screen.getByTestId("label-X")).getByText("Untitled");
    // Inline-block inside the clipping value span, so its padding holds the overhang.
    expect(ph.parentElement).toHaveClass("arbor-cell-value");
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    const rules = [...css.matchAll(/\.arbor-cell-empty\.is-placeholder\s*\{([^}]*)\}/g)].map((m) => m[1]).join(";");
    expect(rules).toMatch(/font-style:\s*italic/);
    expect(rules).toMatch(/display:\s*inline-block/);
    expect(rules).toMatch(/padding-right:\s*0\.\d+em/);
  });
});

describe("Draft bar", () => {
  it("names the approvers of the staged drafts", async () => {
    const { client } = mockClient({
      snapshot: loginAs("A"),
      drafts: [{ name: "D1", node: "X", column: "col:budget", value: 777, base_version: 0 }],
    });
    render(<App client={client} sheetName="S" />);
    const bar = await screen.findByTestId("draft-bar");
    expect(bar).toHaveTextContent("1 draft");
    expect(within(bar).getByTestId("draft-bar-to")).toHaveTextContent("to C");
    const td = screen.getByTestId("row-X").querySelector('[data-column="col:budget"]') as HTMLElement;
    expect(td).toHaveClass("is-draft");
  });
});

vi.setConfig({ testTimeout: 10_000 });
