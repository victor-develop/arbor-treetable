import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SelectSplitCell } from "./cells/SelectSplitCell";

const statusOptions = { groups: [{ label: "Stage", options: ["todo", "doing", "done"] }] };
const tagOptions = { groups: [{ label: "Tags", options: ["urgent", "backend"] }] };

const open = () => fireEvent.click(screen.getByTestId("select-trigger"));

describe("SelectSplitCell", () => {
  it("rests as a pill of the chosen value; the dropdown lists the snapshot options, not hardcoded (WEB_UI-031)", () => {
    render(
      <SelectSplitCell type="single-select-split" value={["todo"]} options={statusOptions} canEdit onCommit={() => {}} />,
    );
    // At rest: only the selected value, as a pill — no segment per option.
    expect(screen.getByTestId("pill-todo")).toBeInTheDocument();
    expect(screen.queryByTestId("select-option-doing")).toBeNull();
    open();
    expect(screen.getByTestId("select-option-todo")).toBeInTheDocument();
    expect(screen.getByTestId("select-option-doing")).toBeInTheDocument();
    expect(screen.getByTestId("select-option-done")).toBeInTheDocument();
  });

  it("an empty value rests blank (no pill, no placeholder text)", () => {
    render(<SelectSplitCell type="single-select-split" value={[]} options={statusOptions} canEdit onCommit={() => {}} />);
    expect(screen.queryByTestId("select-pills")).toBeNull();
    expect(screen.getByTestId("select-trigger").textContent).toBe("");
  });

  it("single-select commits a single-element array, replaces, and closes (WEB_UI-027/-034)", () => {
    const onCommit = vi.fn();
    render(
      <SelectSplitCell type="single-select-split" value={["todo"]} options={statusOptions} canEdit onCommit={onCommit} />,
    );
    open();
    fireEvent.click(screen.getByTestId("select-option-done"));
    expect(onCommit).toHaveBeenCalledWith(["done"]);
    expect(screen.queryByTestId("select-dropdown")).toBeNull();
  });

  it("single-select can be cleared from the dropdown", () => {
    const onCommit = vi.fn();
    render(
      <SelectSplitCell type="single-select-split" value={["todo"]} options={statusOptions} canEdit onCommit={onCommit} />,
    );
    open();
    fireEvent.click(screen.getByTestId("select-clear"));
    expect(onCommit).toHaveBeenCalledWith([]);
  });

  it("multi-select toggles checkboxes and commits ONCE when it closes (WEB_UI-028)", () => {
    const onCommit = vi.fn();
    render(
      <SelectSplitCell type="multi-select-split" value={["urgent"]} options={tagOptions} canEdit onCommit={onCommit} />,
    );
    open();
    fireEvent.click(screen.getByTestId("select-option-backend"));
    // Still open, nothing committed yet; the option reads as checked.
    expect(screen.getByTestId("select-dropdown")).toBeInTheDocument();
    expect(screen.getByTestId("select-option-backend")).toHaveAttribute("aria-selected", "true");
    expect(onCommit).not.toHaveBeenCalled();
    // Outside click closes and commits.
    fireEvent.mouseDown(document.body);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(["urgent", "backend"]);
    expect(screen.queryByTestId("select-dropdown")).toBeNull();
  });

  it("multi-select deselect removes one, preserves rest; Escape commits (WEB_UI-029)", () => {
    const onCommit = vi.fn();
    render(
      <SelectSplitCell type="multi-select-split" value={["urgent", "backend"]} options={tagOptions} canEdit onCommit={onCommit} />,
    );
    open();
    fireEvent.click(screen.getByTestId("select-option-urgent"));
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(onCommit).toHaveBeenCalledWith(["backend"]);
  });

  it("multi-select closing without a change commits nothing", () => {
    const onCommit = vi.fn();
    render(
      <SelectSplitCell type="multi-select-split" value={["urgent"]} options={tagOptions} canEdit onCommit={onCommit} />,
    );
    open();
    fireEvent.click(screen.getByTestId("select-done"));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("non-owned select renders in suggest mode, names the approver, and still produces intent (WEB_UI-030)", () => {
    const onCommit = vi.fn();
    render(
      <SelectSplitCell
        type="single-select-split"
        value={["todo"]}
        options={statusOptions}
        canEdit={false}
        label="Status"
        approver="maya@acme.dev"
        onCommit={onCommit}
      />,
    );
    expect(screen.getByTestId("split-cell")).toHaveAttribute("data-mode", "suggest");
    open();
    expect(screen.getByTestId("select-suggest-head")).toHaveTextContent("Suggest a change · Status");
    expect(screen.getByTestId("select-suggest-head")).toHaveTextContent("maya@acme.dev approves");
    fireEvent.click(screen.getByTestId("select-option-done"));
    expect(onCommit).toHaveBeenCalledWith(["done"]);
  });

  it("suggest header falls back to a generic line when the approver is unknown", () => {
    render(
      <SelectSplitCell type="single-select-split" value={[]} options={statusOptions} canEdit={false} onCommit={() => {}} />,
    );
    open();
    expect(screen.getByTestId("select-suggest-head")).toHaveTextContent(
      "Your change will be sent as a suggestion",
    );
  });

  it("uses listbox semantics: a haspopup trigger; multi is aria-multiselectable (WEB_UI-035)", () => {
    const { rerender } = render(
      <SelectSplitCell type="single-select-split" value={[]} options={statusOptions} label="Status" canEdit onCommit={() => {}} />,
    );
    const trigger = screen.getByTestId("select-trigger");
    expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    open();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("listbox", { name: "Status" });
    expect(list).not.toHaveAttribute("aria-multiselectable");
    expect(within(list).getAllByRole("option")).toHaveLength(3);
    fireEvent.keyDown(list, { key: "Escape" });
    rerender(
      <SelectSplitCell type="multi-select-split" value={[]} options={tagOptions} label="Tags" canEdit onCommit={() => {}} />,
    );
    open();
    expect(screen.getByRole("listbox", { name: "Tags" })).toHaveAttribute("aria-multiselectable", "true");
  });

  it("option groups render as labelled sections of the listbox", () => {
    const grouped = {
      groups: [
        { label: "Open", options: ["todo", "doing"] },
        { label: "Closed", options: ["done"] },
      ],
    };
    render(<SelectSplitCell type="single-select-split" value={[]} options={grouped} canEdit onCommit={() => {}} />);
    open();
    expect(screen.getByRole("group", { name: "Open" })).toContainElement(screen.getByTestId("select-option-doing"));
    expect(screen.getByRole("group", { name: "Closed" })).toContainElement(screen.getByTestId("select-option-done"));
  });

  it("keyboard: ArrowDown opens, arrows move, Enter picks; Escape closes without a change", () => {
    const onCommit = vi.fn();
    render(
      <SelectSplitCell type="single-select-split" value={["todo"]} options={statusOptions} canEdit onCommit={onCommit} />,
    );
    const trigger = screen.getByTestId("select-trigger");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const list = screen.getByRole("listbox");
    expect(list).toHaveFocus();
    // Opens on the current value ("todo"); two steps down is "done".
    expect(list.getAttribute("aria-activedescendant")).toBe(screen.getByTestId("select-option-todo").id);
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(list.getAttribute("aria-activedescendant")).toBe(screen.getByTestId("select-option-done").id);
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith(["done"]);
    expect(trigger).toHaveFocus();

    onCommit.mockClear();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByTestId("select-dropdown")).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("keyboard on multi: Space toggles the active option, Escape commits", () => {
    const onCommit = vi.fn();
    render(<SelectSplitCell type="multi-select-split" value={[]} options={tagOptions} canEdit onCommit={onCommit} />);
    fireEvent.keyDown(screen.getByTestId("select-trigger"), { key: "ArrowDown" });
    const list = screen.getByRole("listbox");
    fireEvent.keyDown(list, { key: " " });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: " " });
    fireEvent.keyDown(list, { key: "Escape" });
    expect(onCommit).toHaveBeenCalledWith(["urgent", "backend"]);
  });

  it("type-to-filter appears only past 7 options and narrows the list", () => {
    const many = { groups: [{ label: "", options: ["a1", "a2", "b1", "b2", "c1", "c2", "d1", "d2"] }] };
    const onCommit = vi.fn();
    render(<SelectSplitCell type="single-select-split" value={[]} options={many} canEdit onCommit={onCommit} />);
    open();
    const filter = screen.getByTestId("select-filter");
    expect(filter).toHaveFocus();
    expect(filter).toHaveAttribute("role", "combobox");
    fireEvent.change(filter, { target: { value: "b" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["b1", "b2"]);
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    fireEvent.keyDown(filter, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith(["b2"]);
  });

  it("no filter box at 7 options or fewer", () => {
    render(<SelectSplitCell type="single-select-split" value={[]} options={statusOptions} canEdit onCommit={() => {}} />);
    open();
    expect(screen.queryByTestId("select-filter")).toBeNull();
  });

  it("multi rests as several pills and overflows into +N when the budget runs out", () => {
    const opts = { groups: [{ label: "", options: ["urgent", "backend", "frontend", "infra"] }] };
    const { rerender } = render(
      <SelectSplitCell type="multi-select-split" value={["urgent", "backend"]} options={opts} canEdit onCommit={() => {}} />,
    );
    expect(screen.getByTestId("pill-urgent")).toBeInTheDocument();
    expect(screen.getByTestId("pill-backend")).toBeInTheDocument();
    expect(screen.queryByTestId("pill-more")).toBeNull();
    rerender(
      <SelectSplitCell
        type="multi-select-split"
        value={["urgent", "backend", "frontend", "infra"]}
        options={opts}
        budget={120}
        canEdit
        onCommit={() => {}}
      />,
    );
    expect(screen.getByTestId("pill-urgent")).toBeInTheDocument();
    expect(screen.getByTestId("pill-more")).toHaveTextContent("+3");
    expect(screen.getByTestId("pill-more")).toHaveAttribute("title", "backend, frontend, infra");
  });

  it("pills carry a deterministic tone; well-known statuses get semantic ones", () => {
    const opts = { groups: [{ label: "", options: ["Done", "Blocked", "Alpha"] }] };
    const { unmount } = render(
      <SelectSplitCell type="multi-select-split" value={["Done", "Blocked", "Alpha"]} options={opts} canEdit onCommit={() => {}} />,
    );
    expect(screen.getByTestId("pill-Done")).toHaveAttribute("data-tone", "green");
    expect(screen.getByTestId("pill-Blocked")).toHaveAttribute("data-tone", "red");
    const tone = screen.getByTestId("pill-Alpha").getAttribute("data-tone");
    unmount();
    render(<SelectSplitCell type="single-select-split" value={["Alpha"]} options={opts} canEdit onCommit={() => {}} />);
    expect(screen.getByTestId("pill-Alpha")).toHaveAttribute("data-tone", tone!);
  });

  it("flags an out-of-set legacy value (WEB_UI-033)", () => {
    render(
      <SelectSplitCell type="single-select-split" value={["archived"]} options={statusOptions} canEdit onCommit={() => {}} />,
    );
    expect(screen.getByTestId("legacy-archived")).toHaveTextContent("archived (legacy)");
  });
});
