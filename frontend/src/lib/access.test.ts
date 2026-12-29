import { describe, expect, it } from "vitest";
import { loginAs } from "../test/fixture";
import { accessSummary, approvalText } from "./access";

describe("accessSummary", () => {
  it("counts the columns the viewer edits directly", () => {
    // B owns name + notes and edits status. Name is the label (Item) column,
    // so the count covers the 4 data columns: Status + Notes.
    const a = accessSummary(loginAs("B"));
    expect(a.label).toBe("You edit 2 of 4 columns");
    expect(a.editable.map((c) => c.label)).toEqual(["Name", "Status", "Notes"]);
    expect(a.ownsSheet).toBe(false);
  });
  it("groups suggest-only columns by who approves them", () => {
    const a = accessSummary(loginAs("B"));
    expect(a.suggest).toEqual([{ approval: "C approves", columns: expect.any(Array) }]);
    expect(a.suggest[0].columns.map((c) => c.label)).toEqual(["Budget", "Tags"]);
  });
  it("keeps read-only columns (editable: false) out of the suggest list", () => {
    const snap = loginAs("B");
    snap.columns = snap.columns.map((c) => (c.name === "col:budget" ? { ...c, editable: false } : c));
    const a = accessSummary(snap);
    expect(a.readOnly.map((c) => c.label)).toEqual(["Budget"]);
    expect(a.suggest[0].columns.map((c) => c.label)).toEqual(["Tags"]);
  });
  it("names the branches whose structure the viewer controls (topmost only)", () => {
    // D owns P2 and its children Y, Z.
    expect(accessSummary(loginAs("D")).branchRoots.map((n) => n.name)).toEqual(["P2"]);
  });
  it("says 'You own this sheet' for the structural owner who edits every column", () => {
    const snap = loginAs("A");
    snap.columns = snap.columns.map((c) => ({ ...c, can_edit: true }));
    expect(accessSummary(snap).label).toBe("You own this sheet");
    expect(accessSummary(snap).ownsSheet).toBe(true);
    expect(accessSummary(loginAs("A")).label).toBe("You edit 0 of 4 columns");
  });
});

describe("approvalText", () => {
  const col = (owner: string, approvers?: string[]) =>
    ({ ...loginAs("B").columns[0], column_owner: owner, approvers });
  it("names the owner alone when nobody else may approve", () => {
    expect(approvalText(col("maya"))).toBe("maya approves");
    expect(approvalText(col("maya", ["maya"]))).toBe("maya approves");
  });
  it("puts the owner first and names a single co-approver", () => {
    expect(approvalText(col("maya", ["leo", "maya"]))).toBe("maya or leo approve");
  });
  it("counts the rest when several others may approve", () => {
    expect(approvalText(col("maya", ["ava", "leo", "maya"]))).toBe("maya or 2 others approve");
  });
  it("is null when no approver is known", () => {
    expect(approvalText(col(""))).toBeNull();
  });
});
