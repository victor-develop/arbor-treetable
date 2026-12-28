// Pure sheet-layout helpers: column widths that follow content, and the sheet
// header's display title. No DOM, so both are unit-testable.

import type { SnapshotColumn, SnapshotNode } from "../api";
import { flattenOptions } from "./cells";
import type { TreeRow } from "./tree";

export const LABEL_MIN = 240;
export const LABEL_MAX = 380;
export const LONG_MIN = 240;
export const LONG_MAX = 560;
// Label-cell geometry (keep in sync with styles.css): drag gutter, per-level
// indent, chevron slot, cell padding, plus room for the hover action cluster.
export const GUTTER = 22;
export const INDENT = 20;
const CHEVRON = 24;
const LABEL_CHROME = 12 + 56;

// Approximate rendered width of `text` at `px` (Inter-ish metrics). Wide
// (CJK / fullwidth) glyphs count ~1em, capitals ~0.68em, the rest ~0.56em.
const WIDE: [number, number][] = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0x1f300, 0x1faff],
  [0x20000, 0x3fffd],
];

export function textWidth(text: string, px = 13): number {
  let em = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (WIDE.some(([lo, hi]) => cp >= lo && cp <= hi)) {
      em += 1;
    } else if (/[A-Z0-9@#%&MW]/.test(ch)) {
      em += 0.68;
    } else {
      em += 0.56;
    }
  }
  return Math.ceil(em * px);
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

// A node's label as display text; "" when it has none.
export function nodeLabelText(node: SnapshotNode, labelColumn: string | null): string {
  const v = labelColumn ? (node.values[labelColumn] ?? node.label) : node.label;
  if (v == null) return "";
  return Array.isArray(v) ? v.join(", ") : String(v);
}

// Item column: fit the longest label at its indent, clamped LABEL_MIN..MAX.
// Empty labels measure as their "Untitled" placeholder.
export function labelColumnWidth(rows: TreeRow[], labelOf: (row: TreeRow) => string): number {
  let widest = 0;
  for (const row of rows) {
    const text = labelOf(row).trim() || "Untitled";
    const w = row.depth * INDENT + textWidth(text);
    if (w > widest) widest = w;
  }
  return clamp(GUTTER + CHEVRON + widest + LABEL_CHROME, LABEL_MIN, LABEL_MAX);
}

// Select-split cells still draw every option as a segment, so size the column
// to the segmented control (phase 2 turns these into a single pill).
function splitWidth(c: SnapshotColumn): number {
  const opts = flattenOptions(c.options);
  const segments = opts.reduce((n, o) => n + textWidth(o, 12) + 20, 0);
  return clamp(segments + 8 + 24, 120, 440);
}

// Fixed width for short typed columns; null = long text (takes leftover space).
export function fixedColumnWidth(c: SnapshotColumn): number | null {
  switch (c.type) {
    case "number":
      return 112;
    case "single-select-split":
    case "multi-select-split":
      return splitWidth(c);
    case "multiline-text":
      return null;
    default:
      return 180;
  }
}

export type ColumnLayout = {
  label: number;
  // Per data column, in the order given.
  data: number[];
  // Sum of every column (the table's minimum width).
  total: number;
};

// Widths for the label column + every data column. An explicit width (the
// user's View resize) always wins. Long-text columns share whatever the
// viewport has left after the fixed ones, clamped LONG_MIN..LONG_MAX; nothing
// is stretched beyond that — leftover space stays empty.
export function layoutColumns(
  labelColumn: SnapshotColumn | undefined,
  dataColumns: SnapshotColumn[],
  autoLabelWidth: number,
  viewportWidth: number,
  extra = 0,
): ColumnLayout {
  const label = labelColumn?.width ?? autoLabelWidth;
  const fixed = dataColumns.map((c) => c.width ?? fixedColumnWidth(c));
  const flexCount = fixed.filter((w) => w === null).length;
  const used = label + extra + fixed.reduce<number>((n, w) => n + (w ?? 0), 0);
  const flex = flexCount
    ? clamp(Math.floor((viewportWidth - used) / flexCount), LONG_MIN, LONG_MAX)
    : 0;
  const data = fixed.map((w) => w ?? flex);
  return { label, data, total: label + extra + data.reduce((n, w) => n + w, 0) };
}

// Ids minted for sheets created without a name (createSheet → 11 url-safe
// chars), e.g. "EYvhT5kNCDU". Mixed case plus a digit/-/_ or several
// capitals, so a CamelCase name like "OrderImport" still reads as a name.
export function isAutoSheetName(name: string): boolean {
  if (!/^[A-Za-z0-9_-]{10,12}$/.test(name)) return false;
  if (!/[a-z]/.test(name) || !/[A-Z]/.test(name)) return false;
  return /[0-9_-]/.test(name) || (name.match(/[A-Z]/g) ?? []).length >= 3;
}

export type SheetHeading = {
  text: string;
  untitled: boolean;
  // The sheet id, shown as a chip when the heading is not the id itself.
  idChip: string | null;
};

export function sheetHeading(name: string, title: string | null | undefined): SheetHeading {
  const t = (title ?? "").trim();
  if (t && t !== name) return { text: t, untitled: false, idChip: name };
  if (isAutoSheetName(name)) return { text: "Untitled sheet", untitled: true, idChip: name };
  return { text: name, untitled: false, idChip: null };
}
