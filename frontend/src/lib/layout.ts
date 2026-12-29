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
const LABEL_CHROME = 12 + 16;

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

// Select cells render the chosen value as a pill: text at 12px plus padding,
// the tone dot and its gap. Keep in sync with .arbor-pill in styles.css.
export function pillWidth(text: string): number {
  return textWidth(text, 12) + 27;
}
// Horizontal chrome around a cell's content: td padding (2 × 10) plus the
// cell box's right reserve for the pending dot / comment glyph.
const CELL_CHROME = 36;
// Room for a multi-select's "+N" overflow chip next to the first pill.
export const MORE_CHIP = 32;

// A select column only needs room for its widest single pill (the value shown
// at rest), not the whole option list; multi adds room for the "+N" chip.
export function selectColumnWidth(c: SnapshotColumn): number {
  const opts = flattenOptions(c.options);
  const widest = opts.reduce((w, o) => Math.max(w, pillWidth(o)), 0);
  const more = c.type === "multi-select-split" ? MORE_CHIP : 0;
  return clamp(widest + CELL_CHROME + more, 88, 280);
}

// Can the viewer only suggest on this column? Mode-independent, so Live and
// Proposed reserve the same header room.
export function isSuggestOnly(c: SnapshotColumn): boolean {
  return !c.can_edit && c.editable !== false;
}

// The header must fit its label (12px semibold) plus the "suggest" badge when
// the viewer can only suggest there.
export const SUGGEST_BADGE = 64;
// Header chrome beside the label: th padding plus the drag grip and its gap.
const HEADER_CHROME = 24 + 18;
export function headerWidth(c: SnapshotColumn): number {
  const label = Math.ceil(textWidth(c.label ?? "", 12) * 1.06);
  return label + HEADER_CHROME + (isSuggestOnly(c) ? SUGGEST_BADGE : 0);
}

// Plain text columns fit their widest value, clamped TEXT_MIN..TEXT_MAX.
export const TEXT_MIN = 120;
export const TEXT_MAX = 240;
export function textColumnWidth(values: string[]): number {
  const widest = values.reduce((w, v) => Math.max(w, textWidth(v)), 0);
  return clamp(widest + CELL_CHROME, TEXT_MIN, TEXT_MAX);
}

// Fixed width for short typed columns; null = long text (takes leftover space).
// `sample` is the column's visible values; without it text columns get 180.
export function fixedColumnWidth(c: SnapshotColumn, sample?: string[]): number | null {
  let w: number;
  switch (c.type) {
    case "number":
      w = 112;
      break;
    case "single-select-split":
    case "multi-select-split":
      w = selectColumnWidth(c);
      break;
    case "multiline-text":
      return null;
    default:
      w = sample ? textColumnWidth(sample) : 180;
  }
  return Math.max(w, headerWidth(c));
}

// How many of `values` fit as pills in `budget` px, reserving room for a "+N"
// chip when some are left over. At least one pill always shows (it truncates).
export function fitPills(values: string[], budget: number): number {
  let used = 0;
  for (let i = 0; i < values.length; i++) {
    const w = pillWidth(values[i]) + (i > 0 ? 4 : 0);
    const reserve = i < values.length - 1 ? MORE_CHIP : 0;
    if (i > 0 && used + w + reserve > budget) return i;
    used += w;
  }
  return values.length;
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
  samples?: Record<string, string[]>,
): ColumnLayout {
  const label = labelColumn?.width ?? autoLabelWidth;
  const fixed = dataColumns.map((c) => c.width ?? fixedColumnWidth(c, samples?.[c.name]));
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
