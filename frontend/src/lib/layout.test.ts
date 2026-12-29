import { describe, expect, it } from "vitest";
import type { SnapshotColumn, SnapshotNode } from "../api";
import {
  MORE_CHIP,
  SUGGEST_BADGE,
  fitPills,
  headerWidth,
  pillWidth,
  selectColumnWidth,
  LABEL_MAX,
  LABEL_MIN,
  LONG_MAX,
  LONG_MIN,
  isAutoSheetName,
  labelColumnWidth,
  layoutColumns,
  nodeLabelText,
  sheetHeading,
  TEXT_MAX,
  TEXT_MIN,
  textColumnWidth,
  textWidth,
} from "./layout";
import type { TreeRow } from "./tree";

const col = (over: Partial<SnapshotColumn>): SnapshotColumn => ({
  name: "c",
  field: "c",
  label: "c",
  type: "text",
  is_label: false,
  column_owner: "o",
  editors: [],
  can_edit: true,
  ...over,
});

const row = (label: string, depth = 0): TreeRow => ({
  node: { name: label, parent: null, lft: 0, rgt: 0, label, values: {} } as SnapshotNode,
  depth,
  hasChildren: false,
});

describe("textWidth", () => {
  it("grows with length and counts CJK glyphs as wide", () => {
    expect(textWidth("abc")).toBeLessThan(textWidth("abcdef"));
    expect(textWidth("染头发")).toBeGreaterThan(textWidth("abc"));
  });
});

describe("labelColumnWidth", () => {
  const w = (rows: TreeRow[]) => labelColumnWidth(rows, (r) => r.node.label ?? "");
  it("floors short labels at 240px", () => {
    expect(w([row("A")])).toBe(LABEL_MIN);
  });
  it("caps long labels at 380px", () => {
    expect(w([row("x".repeat(300))])).toBe(LABEL_MAX);
  });
  it("counts indentation, so a deep label needs more room than a root one", () => {
    const label = "Apple Pay / Google Pay integration";
    expect(w([row(label, 3)])).toBeGreaterThan(w([row(label, 0)]));
  });
  it("measures an empty label as its 'Untitled' placeholder", () => {
    expect(w([row("")])).toBe(w([row("Untitled")]));
  });
});

describe("layoutColumns", () => {
  it("fixes short types, lets long text take the leftover, clamped 240–560", () => {
    const cols = [col({ type: "number" }), col({ type: "text" }), col({ type: "multiline-text" })];
    const wide = layoutColumns(undefined, cols, 260, 5000);
    expect(wide.data).toEqual([112, 180, LONG_MAX]);
    const narrow = layoutColumns(undefined, cols, 260, 300);
    expect(narrow.data[2]).toBe(LONG_MIN);
    const mid = layoutColumns(undefined, cols, 260, 260 + 112 + 180 + 400);
    expect(mid.data[2]).toBe(400);
    expect(mid.total).toBe(260 + 112 + 180 + 400);
  });
  it("never stretches beyond the cap — leftover space stays empty", () => {
    const { total } = layoutColumns(undefined, [col({ type: "text" })], 240, 1440);
    expect(total).toBe(240 + 180);
  });
  it("respects explicit widths (the View resize) on any column, label included", () => {
    const out = layoutColumns(col({ is_label: true, width: 300 }), [col({ type: "multiline-text", width: 222 })], 240, 2000);
    expect(out.label).toBe(300);
    expect(out.data).toEqual([222]);
  });
  it("sizes select-split columns to their widest option", () => {
    const few = col({ type: "single-select-split", options: { groups: [{ label: "", options: ["P0", "P1"] }] } });
    const many = col({
      type: "single-select-split",
      options: { groups: [{ label: "", options: ["Not started", "In progress", "Blocked", "Done"] }] },
    });
    const [a, b] = layoutColumns(undefined, [few, many], 240, 0).data;
    expect(a).toBeLessThan(b);
  });
});

describe("select columns", () => {
  const sel = (options: string[], over: Partial<SnapshotColumn> = {}) =>
    col({ type: "single-select-split", label: "S", options: { groups: [{ label: "", options }] }, ...over });

  it("sizes from the longest option pill, not the sum of every option", () => {
    const status = sel(["Not started", "In progress", "Blocked", "Done"]);
    const longest = pillWidth("Not started");
    expect(selectColumnWidth(status)).toBe(longest + 36);
    expect(selectColumnWidth(sel(["Not started", "In progress", "Blocked", "Done", "A", "B"]))).toBe(
      selectColumnWidth(status),
    );
    expect(selectColumnWidth(sel(["Not started", "Waiting on another team"]))).toBeGreaterThan(
      selectColumnWidth(status),
    );
  });
  it("multi-select keeps room for the +N chip", () => {
    const opts = ["Not started", "Done"];
    expect(selectColumnWidth(sel(opts, { type: "multi-select-split" }))).toBe(
      selectColumnWidth(sel(opts)) + MORE_CHIP,
    );
  });
  it("fitPills shows what fits and leaves room for +N", () => {
    expect(fitPills([], 100)).toBe(0);
    expect(fitPills(["a", "b"], 1000)).toBe(2);
    expect(fitPills(["a long value", "another long one", "third"], pillWidth("a long value") + 10)).toBe(1);
    expect(fitPills(["x".repeat(80)], 40)).toBe(1);
  });
});

describe("header width", () => {
  it("reserves room for the 'suggest' badge on columns the viewer can only suggest on", () => {
    const editable = col({ label: "Priority", can_edit: true });
    const suggest = col({ label: "Priority", can_edit: false });
    const readOnly = col({ label: "Priority", can_edit: false, editable: false });
    expect(headerWidth(suggest)).toBe(headerWidth(editable) + SUGGEST_BADGE);
    expect(headerWidth(readOnly)).toBe(headerWidth(editable));
  });
  it("a narrow column grows to fit its header + badge", () => {
    const p = col({ type: "single-select-split", label: "Priority", can_edit: false, options: { groups: [{ label: "", options: ["P0", "P1"] }] } });
    const [w] = layoutColumns(undefined, [p], 240, 0).data;
    expect(w).toBe(headerWidth(p));
    expect(w).toBeGreaterThan(selectColumnWidth(p));
  });
});

describe("dense roadmap at 1440", () => {
  it("six columns (two selects) fit next to the Item column without horizontal scroll", () => {
    const options = (o: string[]) => ({ groups: [{ label: "", options: o }] });
    const cols = [
      col({ label: "Status", type: "single-select-split", options: options(["Not started", "In progress", "Blocked", "Done"]) }),
      col({ label: "Owner", type: "text", can_edit: false }),
      col({ label: "Priority", type: "single-select-split", can_edit: false, options: options(["P0", "P1", "P2"]) }),
      col({ label: "Due date", type: "text", can_edit: false }),
      col({ label: "Estimate (d)", type: "number" }),
      col({ label: "Notes", type: "multiline-text" }),
    ];
    const label = labelColumnWidth([row("Apple Pay / Google Pay", 2)], (r) => r.node.label ?? "");
    const { total } = layoutColumns(undefined, cols, label, 1440);
    expect(total).toBeLessThanOrEqual(1440);
  });
});

describe("nodeLabelText", () => {
  it("reads the label column, falling back to node.label, else empty", () => {
    const n = { name: "N1", values: { L: "Hello" }, label: "x" } as unknown as SnapshotNode;
    expect(nodeLabelText(n, "L")).toBe("Hello");
    expect(nodeLabelText({ ...n, values: {} }, "L")).toBe("x");
    expect(nodeLabelText({ ...n, values: {}, label: null }, "L")).toBe("");
  });
});

describe("sheet heading", () => {
  it("recognizes auto-generated sheet ids", () => {
    expect(isAutoSheetName("EYvhT5kNCDU")).toBe(true);
    expect(isAutoSheetName("bxL4yRRF534")).toBe(true);
    expect(isAutoSheetName("AbCdEfGhIjK")).toBe(true); // no digit, many capitals
    expect(isAutoSheetName("p12")).toBe(false);
    expect(isAutoSheetName("roadmap")).toBe(false);
    expect(isAutoSheetName("OrderImport")).toBe(false); // CamelCase name
    expect(isAutoSheetName("q1-roadmap")).toBe(false);
  });
  it("uses the title when set, with the id as a chip", () => {
    expect(sheetHeading("roadmap", "Q1 Product Roadmap")).toEqual({
      text: "Q1 Product Roadmap",
      untitled: false,
      idChip: "roadmap",
    });
  });
  it("falls back to 'Untitled sheet' + id chip for an untitled auto-named sheet", () => {
    expect(sheetHeading("EYvhT5kNCDU", "")).toEqual({
      text: "Untitled sheet",
      untitled: true,
      idChip: "EYvhT5kNCDU",
    });
    expect(sheetHeading("EYvhT5kNCDU", undefined).text).toBe("Untitled sheet");
  });
  it("shows a readable name as is (no chip) when there is no separate title", () => {
    expect(sheetHeading("p12", "")).toEqual({ text: "p12", untitled: false, idChip: null });
    expect(sheetHeading("p12", "p12")).toEqual({ text: "p12", untitled: false, idChip: null });
  });
});

describe("text columns follow their content", () => {
  it("fit the widest value, floored at TEXT_MIN and capped at TEXT_MAX", () => {
    expect(textColumnWidth([])).toBe(TEXT_MIN);
    expect(textColumnWidth(["2027-02-14", "Maya Chen"])).toBeLessThan(140);
    const long = textColumnWidth(["A fairly long owner name, Esq."]);
    expect(long).toBeGreaterThan(TEXT_MIN);
    expect(long).toBeLessThanOrEqual(TEXT_MAX);
    expect(textColumnWidth(["x".repeat(200)])).toBe(TEXT_MAX);
  });
  it("layoutColumns uses the sampled values for text columns", () => {
    const text = col({ type: "text", can_edit: true });
    const withSample = layoutColumns(undefined, [text], 240, 1440, 0, { [text.name]: ["short"] });
    const without = layoutColumns(undefined, [text], 240, 1440);
    expect(withSample.data[0]).toBeLessThan(without.data[0]);
  });
});

