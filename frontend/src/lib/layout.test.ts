import { describe, expect, it } from "vitest";
import type { SnapshotColumn, SnapshotNode } from "../api";
import {
  LABEL_MAX,
  LABEL_MIN,
  LONG_MAX,
  LONG_MIN,
  isAutoSheetName,
  labelColumnWidth,
  layoutColumns,
  nodeLabelText,
  sheetHeading,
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
  it("sizes select-split columns to their options", () => {
    const few = col({ type: "single-select-split", options: { groups: [{ label: "", options: ["P0", "P1"] }] } });
    const many = col({
      type: "single-select-split",
      options: { groups: [{ label: "", options: ["Not started", "In progress", "Blocked", "Done"] }] },
    });
    const [a, b] = layoutColumns(undefined, [few, many], 240, 0).data;
    expect(a).toBeLessThan(b);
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
