// Sheet page layout (redesign phase 1): app bar title, one-at-a-time toolbar
// popovers, the read-only Proposed toolbar with Live's exact grid geometry,
// "Untitled" rows, blank empty cells, the empty-sheet card, and zero-count hiding.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { loginAs, mockClient } from "./test/fixture";
import type { Snapshot } from "./api";

afterEach(() => {
  window.history.replaceState({}, "", "http://localhost/");
  vi.restoreAllMocks();
});

async function renderSheet(snapshot: Snapshot) {
  const utils = mockClient({ snapshot });
  const r = render(<App client={utils.client} sheetName={snapshot.sheet.name} />);
  await screen.findByTestId("sheet-toolbar");
  return { ...utils, ...r };
}

describe("App bar — sheet title", () => {
  it("shows sheet.title with the sheet id as a chip", async () => {
    await renderSheet(loginAs("B", { sheet: { name: "roadmap", title: "Q1 Product Roadmap", structural_owner: "A", settings: {} } }));
    expect(screen.getByTestId("sheet-name")).toHaveTextContent(/^Q1 Product Roadmap$/);
    expect(screen.getByTestId("sheet-id")).toHaveTextContent("roadmap");
  });

  it("an untitled, auto-named sheet reads 'Untitled sheet' + a monospace id chip", async () => {
    await renderSheet(loginAs("B", { sheet: { name: "EYvhT5kNCDU", title: "", structural_owner: "A", settings: {} } }));
    const h1 = screen.getByTestId("sheet-name");
    expect(h1).toHaveTextContent(/^Untitled sheet$/);
    expect(h1).toHaveClass("is-untitled");
    expect(screen.getByTestId("sheet-id")).toHaveTextContent(/^EYvhT5kNCDU$/);
  });

  it("a readable name without a separate title shows as is, no chip", async () => {
    await renderSheet(loginAs("B", { sheet: { name: "p12", title: "p12", structural_owner: "A", settings: {} } }));
    expect(screen.getByTestId("sheet-name")).toHaveTextContent(/^p12$/);
    expect(screen.queryByTestId("sheet-id")).toBeNull();
  });

  it("keeps Watch, Inbox and the ⋯ menu in the app bar", async () => {
    await renderSheet(loginAs("B"));
    expect(screen.getByTestId("subscribe-btn")).toHaveTextContent("Watch");
    expect(screen.getByTestId("nav-inbox")).toHaveAttribute("href", "?inbox=1");
    expect(screen.getByTestId("more-menu-button")).toBeInTheDocument();
    expect(screen.queryByTestId("more-menu")).toBeNull();
  });
});

describe("Toolbar popovers — one at a time", () => {
  const isOpen = (id: string) => screen.getByTestId(id).hasAttribute("open");
  const trigger = (id: string) => screen.getByTestId(id).querySelector("summary")!;

  it("opening Saved views closes View, and vice versa", async () => {
    await renderSheet(loginAs("B"));
    fireEvent.click(trigger("view-disclosure"));
    expect(isOpen("view-disclosure")).toBe(true);
    expect(isOpen("saved-views-disclosure")).toBe(false);

    // A press on the other trigger lands outside the open popover first.
    fireEvent.mouseDown(trigger("saved-views-disclosure"));
    fireEvent.click(trigger("saved-views-disclosure"));
    expect(isOpen("saved-views-disclosure")).toBe(true);
    expect(isOpen("view-disclosure")).toBe(false);

    fireEvent.mouseDown(trigger("view-disclosure"));
    fireEvent.click(trigger("view-disclosure"));
    expect(isOpen("view-disclosure")).toBe(true);
    expect(isOpen("saved-views-disclosure")).toBe(false);
  });

  it("closes on an outside click", async () => {
    await renderSheet(loginAs("B"));
    fireEvent.click(trigger("view-disclosure"));
    expect(isOpen("view-disclosure")).toBe(true);
    // Inside the panel: stays open.
    fireEvent.mouseDown(screen.getByTestId("view-disclosure").querySelector(".arbor-view-menu")!);
    expect(isOpen("view-disclosure")).toBe(true);
    // On the grid: closes.
    fireEvent.mouseDown(screen.getByTestId("tree-table"));
    expect(isOpen("view-disclosure")).toBe(false);
  });

  it("closes on Escape", async () => {
    await renderSheet(loginAs("B"));
    fireEvent.click(trigger("saved-views-disclosure"));
    expect(isOpen("saved-views-disclosure")).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(isOpen("saved-views-disclosure")).toBe(false);
  });

  it("the ⋯ menu joins the same rule and closes on Escape / outside click", async () => {
    await renderSheet(loginAs("B"));
    fireEvent.click(trigger("view-disclosure"));
    fireEvent.mouseDown(screen.getByTestId("more-menu-button"));
    fireEvent.click(screen.getByTestId("more-menu-button"));
    expect(screen.getByTestId("more-menu")).toBeInTheDocument();
    expect(isOpen("view-disclosure")).toBe(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("more-menu")).toBeNull();
    fireEvent.click(screen.getByTestId("more-menu-button"));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("more-menu")).toBeNull();
  });
});

describe("Toolbar — Add node", () => {
  it("the root Add node lives in the toolbar and adds a top-level node", async () => {
    const { calls } = await renderSheet(loginAs("A"));
    const add = screen.getByTestId("add-root-node");
    expect(screen.getByTestId("sheet-toolbar")).toContainElement(add);
    expect(screen.getByTestId("tree-table").contains(add)).toBe(false);
    fireEvent.click(add);
    await waitFor(() =>
      expect(calls.find((c) => c.action === "addNode")?.params).toEqual({ sheet: "S", parent: null }),
    );
  });
});

describe("Proposed — read-only, same geometry as Live", () => {
  function withPending(): Snapshot {
    const snap = loginAs("B");
    snap.nodes = snap.nodes.map((n) =>
      n.name === "X" ? { ...n, pending: { "col:notes": [{ value: "PROPOSED" }] } } : n,
    );
    return snap;
  }
  const geometry = (container: HTMLElement) => ({
    cols: Array.from(container.querySelectorAll("colgroup col")).map((c) => (c as HTMLElement).style.width),
    indents: Array.from(container.querySelectorAll(".arbor-indent")).map((s) => (s as HTMLElement).style.width),
    // The drag gutter keeps its slot (handle in Live, placeholder in Proposed).
    gutters: Array.from(container.querySelectorAll("tr.arbor-row")).map(
      (r) => r.querySelectorAll(".arbor-drag-handle").length,
    ),
  });

  it("hides Add node, shows the amber read-only message with the pending count, and Back to Live", async () => {
    const { container } = await renderSheet(withPending());
    expect(screen.getByTestId("view-mode-pending")).toHaveTextContent("1");
    fireEvent.click(screen.getByTestId("view-mode-proposed"));
    const toolbar = screen.getByTestId("sheet-toolbar");
    expect(toolbar).toHaveClass("is-preview");
    expect(screen.queryByTestId("add-root-node")).toBeNull();
    expect(screen.getByTestId("proposed-message")).toHaveTextContent(
      "Read-only preview · 1 pending change applied",
    );
    // No header gear either (column settings write).
    expect(container.querySelector('[data-testid^="col-settings-open-"]')).toBeNull();
    fireEvent.click(screen.getByTestId("proposed-back-to-live"));
    expect(screen.getByTestId("view-mode-live")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("add-root-node")).toBeInTheDocument();
  });

  it("with nothing pending, says so and hides the zero count", async () => {
    await renderSheet(loginAs("B"));
    expect(screen.queryByTestId("view-mode-pending")).toBeNull();
    fireEvent.click(screen.getByTestId("view-mode-proposed"));
    expect(screen.getByTestId("proposed-message")).toHaveTextContent(
      "nothing is pending, so this matches Live",
    );
  });

  it("keeps identical column widths, indentation and gutter in both modes", async () => {
    const { container } = await renderSheet(withPending());
    const live = geometry(container);
    expect(live.cols.length).toBeGreaterThan(2);
    fireEvent.click(screen.getByTestId("view-mode-proposed"));
    expect(screen.queryByTestId("drag-handle-X")).toBeNull();
    expect(geometry(container)).toEqual(live);
  });
});

describe("Empty labels and empty cells", () => {
  function unnamed(): Snapshot {
    const snap = loginAs("B");
    snap.nodes = snap.nodes.map((n) =>
      n.name === "X" ? { ...n, label: null, values: { ...n.values, "col:name": null, "col:notes": null } } : n,
    );
    return snap;
  }

  it("an empty label renders a grey italic 'Untitled' that still opens the editor", async () => {
    await renderSheet(unnamed());
    const label = screen.getByTestId("label-X");
    const placeholder = within(label).getByText("Untitled");
    expect(placeholder).toHaveClass("arbor-cell-empty", "is-placeholder");
    fireEvent.click(within(label).getByTestId("cell"));
    expect(screen.getByTestId("cell-input")).toHaveValue("");
  });

  it("empty data cells render blank, not an em dash — in Live and in Proposed", async () => {
    await renderSheet(unnamed());
    const notes = () => screen.getByTestId("row-X").querySelector('[data-column="col:notes"]')!;
    expect(notes().textContent).toBe("");
    expect(screen.getByTestId("row-X").textContent).not.toContain("—");
    fireEvent.click(screen.getByTestId("view-mode-proposed"));
    expect(notes().textContent).toBe("");
    expect(within(screen.getByTestId("label-X")).getByText("Untitled")).toBeInTheDocument();
  });
});

describe("Empty sheet", () => {
  const empty = () => loginAs("A", { nodes: [] });

  it("shows a small card under the header row with the first-row, import and agent actions", async () => {
    const { calls } = await renderSheet(empty());
    const card = screen.getByTestId("empty-sheet");
    // Under the header row: the table (with its header) still renders.
    expect(screen.getByTestId("tree-table").querySelector("thead")).not.toBeNull();
    expect(screen.getByTestId("empty-state")).toContainElement(card);

    fireEvent.click(within(card).getByTestId("empty-import"));
    expect(screen.getByTestId("data-modal")).toBeInTheDocument();
    expect(within(screen.getByTestId("data-modal")).getByTestId("import-export")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("data-modal-close"));

    fireEvent.click(within(card).getByTestId("empty-ask-agent"));
    expect(screen.getByTestId("agent-fab")).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(within(card).getByTestId("empty-add-row"));
    await waitFor(() =>
      expect(calls.find((c) => c.action === "addNode")?.params).toEqual({ sheet: "S", parent: null }),
    );
  });

  it("offers no write actions in Proposed", async () => {
    await renderSheet(empty());
    fireEvent.click(screen.getByTestId("view-mode-proposed"));
    expect(screen.getByTestId("empty-sheet")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-add-row")).toBeNull();
    expect(screen.queryByTestId("empty-import")).toBeNull();
  });
});

describe("Zero counts are hidden", () => {
  it("the governance tabs carry no '0' badges and the panel stays compact when nothing is queued", async () => {
    await renderSheet(loginAs("B"));
    const panel = screen.getByTestId("governance-panel");
    expect(panel).toHaveAttribute("data-compact", "true");
    expect(panel.querySelectorAll(".arbor-count")).toHaveLength(0);
    expect(screen.queryByTestId("cr-inbox")).toBeNull();
    // Still one click away.
    fireEvent.click(screen.getByTestId("governance-tab-changeRequests"));
    expect(screen.getByTestId("cr-inbox")).toBeInTheDocument();
  });
});
