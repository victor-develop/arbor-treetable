// Select cell (single/multi-select-split). At rest the chosen value(s) show as
// compact colored pills; clicking (or Enter/Space/ArrowDown) opens a dropdown of
// the column's options — never hardcoded (WEB_UI-031). Single replaces and
// closes; multi toggles checkboxes and commits once when the dropdown closes
// (outside click, Escape, Tab, Done). Owned vs suggest routing is the caller's:
// this component only reports the next array. a11y: a button with
// aria-haspopup="listbox" opening a listbox of options (WEB_UI-035).

import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { SelectOptions } from "../../api";
import { flattenOptions, toggleOption, valuesEqual } from "../../lib/cells";
import { fitPills } from "../../lib/layout";
import { pillTone } from "../../lib/pills";
import { CheckIcon } from "../icons";

type SelectType = "single-select-split" | "multi-select-split";

// Show the filter box once the list stops being glanceable.
const FILTER_THRESHOLD = 7;

// A single-select value may arrive as a bare scalar (e.g. "done") rather than an
// array; normalize so the matching pill renders.
export function selectedValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (value === null || value === undefined || value === "") return [];
  return [String(value)];
}

type Group = { label: string; options: string[] };

function optionGroups(options?: SelectOptions | null): Group[] {
  const o = options as unknown as Record<string, unknown> | null | undefined;
  if (o && Array.isArray(o.groups)) {
    return (o.groups as Array<{ label?: unknown; options?: unknown }>).map((g) => ({
      label: typeof g?.label === "string" ? g.label : "",
      options: Array.isArray(g?.options) ? (g.options as unknown[]).map(String) : [],
    }));
  }
  const flat = flattenOptions(options);
  return flat.length ? [{ label: "", options: flat }] : [];
}

export function SelectPill({
  option,
  legacy,
  testId,
}: {
  option: string;
  legacy?: boolean;
  testId?: string;
}): JSX.Element {
  return (
    <span
      className={`arbor-pill${legacy ? " is-legacy" : ""}`}
      data-tone={legacy ? "amber" : pillTone(option)}
      data-testid={testId}
      title={legacy ? "Value not in current options" : option}
    >
      <i aria-hidden="true" />
      <span className="arbor-pill-text">
        {option}
        {legacy ? " (legacy)" : ""}
      </span>
    </span>
  );
}

// The resting display: one pill per value, an out-of-set value flagged as
// legacy (WEB_UI-033), and a "+N" chip once `budget` px runs out.
export function SelectPills({
  values,
  options,
  budget,
}: {
  values: string[];
  options?: SelectOptions | null;
  budget?: number;
}): JSX.Element | null {
  if (values.length === 0) return null;
  const known = new Set(flattenOptions(options));
  const shown = budget ? fitPills(values, budget) : values.length;
  const rest = values.slice(shown);
  return (
    <span className="arbor-pills" data-testid="select-pills">
      {values.slice(0, shown).map((v) => {
        const legacy = !known.has(v);
        return <SelectPill key={v} option={v} legacy={legacy} testId={legacy ? `legacy-${v}` : `pill-${v}`} />;
      })}
      {rest.length > 0 && (
        <span className="arbor-pill-more" data-testid="pill-more" title={rest.join(", ")}>
          +{rest.length}
        </span>
      )}
    </span>
  );
}

export function SelectSplitCell({
  type,
  value,
  options,
  canEdit,
  label = "Value",
  approver,
  budget,
  onCommit,
}: {
  type: SelectType;
  value: unknown;
  options?: SelectOptions | null;
  canEdit: boolean;
  // Column label, for the dropdown's accessible name and suggest header.
  label?: string;
  // Who approves a suggestion here (the column owner), when known.
  approver?: string;
  // Pixel room for pills at rest (multi overflows into "+N").
  budget?: number;
  onCommit: (next: string[]) => void;
}): JSX.Element {
  const single = type === "single-select-split";
  const selected = selectedValues(value);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(selected);
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;

  const groups = useMemo(() => optionGroups(options), [options]);
  const all = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const filterable = all.length > FILTER_THRESHOLD;
  const q = filter.trim().toLowerCase();
  const visibleGroups = groups
    .map((g) => (q ? { ...g, options: g.options.filter((o) => o.toLowerCase().includes(q)) } : g))
    .filter((g) => g.options.length > 0);
  const visible = visibleGroups.flatMap((g) => g.options);
  const current = single ? selected : draft;

  // Latest values for the document listeners, which outlive a render.
  const latest = useRef({ draft, selected, single, onCommit });
  latest.current = { draft, selected, single, onCommit };

  const openMenu = () => {
    setDraft(selected);
    setFilter("");
    setActive(Math.max(0, all.indexOf(selected[0] ?? "")));
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    const l = latest.current;
    if (!l.single && !valuesEqual(l.draft, l.selected)) l.onCommit(l.draft);
    if (refocus) triggerRef.current?.focus();
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  const choose = (opt: string) => {
    if (single) {
      setOpen(false);
      onCommit(toggleOption(type, selected, opt));
      triggerRef.current?.focus();
    } else {
      setDraft((d) => toggleOption(type, d, opt));
    }
  };
  const clear = () => {
    if (single) {
      setOpen(false);
      onCommit([]);
      triggerRef.current?.focus();
    } else {
      setDraft([]);
    }
  };

  // Anchor below the cell (flip above when there's no room); the dropdown is
  // portaled to <body> so the grid's overflow never clips it, and follows the
  // cell when the grid or page scrolls.
  const place = () => {
    const anchor = (triggerRef.current?.closest(".arbor-cell") ?? triggerRef.current) as HTMLElement | null;
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const h = popRef.current?.offsetHeight ?? 0;
    const w = Math.max(r.width, 220);
    const below = r.bottom + 4;
    const top = below + h > window.innerHeight - 8 && r.top - h - 4 > 8 ? r.top - h - 4 : below;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    setPos((p) => (p.top === top && p.left === left && p.minWidth === w ? p : { top, left, minWidth: w }));
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  useLayoutEffect(() => {
    if (open) placeRef.current();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    (filterable ? filterRef.current : listRef.current)?.focus({ preventScroll: true });
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (popRef.current?.contains(t) || triggerRef.current?.contains(t));
    const onDown = (e: Event) => {
      if (!inside(e.target)) closeRef.current(false);
    };
    const onMove = (e: Event) => {
      if (!(e.target instanceof Node && popRef.current?.contains(e.target))) placeRef.current();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [open, filterable]);

  useEffect(() => {
    if (!open) return;
    // Keep the active option in view by scrolling the list only (scrollIntoView
    // would also scroll the page under the fixed dropdown).
    const el = document.getElementById(`${baseId}-opt-${active}`);
    const list = listRef.current;
    if (!el || !list) return;
    if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop;
    else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight;
  }, [open, active, baseId]);

  const onPopKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const inFilter = e.target === filterRef.current;
    const last = visible.length - 1;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActive((i) => Math.min(i + 1, last));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActive((i) => Math.max(i - 1, 0));
        break;
      case "Home":
        if (inFilter) return;
        e.preventDefault();
        setActive(0);
        break;
      case "End":
        if (inFilter) return;
        e.preventDefault();
        setActive(last);
        break;
      case "Enter":
        e.preventDefault();
        if (visible[active] !== undefined) choose(visible[active]);
        break;
      case " ":
        if (inFilter) return;
        e.preventDefault();
        if (visible[active] !== undefined) choose(visible[active]);
        break;
      case "Escape":
        // Handled here: the side panel / popovers must not also close.
        e.preventDefault();
        e.stopPropagation();
        close(true);
        break;
      case "Tab":
        e.preventDefault();
        close(true);
        break;
    }
  };

  const optId = (i: number) => `${baseId}-opt-${i}`;
  const activeId = visible.length ? optId(Math.min(active, visible.length - 1)) : undefined;
  let index = -1;
  const renderOption = (opt: string) => {
    index += 1;
    const i = index;
    const isSel = current.includes(opt);
    return (
      <div
        key={opt}
        role="option"
        id={optId(i)}
        aria-selected={isSel}
        className={`arbor-select-option${i === active ? " is-active" : ""}${isSel ? " is-selected" : ""}`}
        data-testid={`select-option-${opt}`}
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActive(i)}
        onClick={() => choose(opt)}
      >
        {!single && (
          <span className="arbor-select-check" aria-hidden="true">
            {isSel && <CheckIcon size={12} />}
          </span>
        )}
        <SelectPill option={opt} />
        {single && isSel && (
          <span className="arbor-select-tick" aria-hidden="true">
            <CheckIcon size={14} />
          </span>
        )}
      </div>
    );
  };

  const shown = open && !single ? draft : selected;
  const pop = open ? (
    <div
      ref={popRef}
      className={`arbor-select-pop${canEdit ? "" : " is-suggest"}`}
      data-testid="select-dropdown"
      style={{ position: "fixed", ...pos }}
      onKeyDown={onPopKey}
    >
      {canEdit ? null : (
        <div className="arbor-select-head" data-testid="select-suggest-head">
          <div className="arbor-select-head-t">Suggest a change · {label}</div>
          <div className="arbor-select-head-s">
            {approver
              ? `${approver} approves. Nothing changes until then.`
              : "Your change will be sent as a suggestion."}
          </div>
        </div>
      )}
      {filterable && (
        <input
          ref={filterRef}
          className="arbor-select-filter"
          data-testid="select-filter"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          aria-label={`Filter ${label} options`}
          placeholder="Type to filter…"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setActive(0);
          }}
        />
      )}
      <div
        ref={listRef}
        role="listbox"
        id={listId}
        className="arbor-select-list"
        tabIndex={-1}
        aria-label={label}
        aria-multiselectable={single ? undefined : true}
        aria-activedescendant={filterable ? undefined : activeId}
      >
        {visibleGroups.map((g, gi) =>
          g.label && groups.length > 1 ? (
            <div key={`g${gi}`} role="group" aria-labelledby={`${baseId}-g${gi}`}>
              <div id={`${baseId}-g${gi}`} role="presentation" className="arbor-select-group">
                {g.label}
              </div>
              {g.options.map(renderOption)}
            </div>
          ) : (
            <Fragment key={`g${gi}`}>{g.options.map(renderOption)}</Fragment>
          ),
        )}
        {visible.length === 0 && (
          <div className="arbor-select-empty" data-testid="select-empty">
            {all.length === 0 ? "This column has no options yet" : "No matching options"}
          </div>
        )}
      </div>
      {(current.length > 0 || !single) && (
        <div className="arbor-select-foot">
          {current.length > 0 && (
            <button
              type="button"
              className="arbor-select-clear"
              data-testid="select-clear"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clear}
            >
              Clear
            </button>
          )}
          {!single && (
            <button
              type="button"
              className="arbor-select-done"
              data-testid="select-done"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => close(true)}
            >
              Done
            </button>
          )}
        </div>
      )}
    </div>
  ) : null;

  return (
    <div
      data-testid="split-cell"
      data-mode={canEdit ? "edit" : "suggest"}
      className={`arbor-split ${canEdit ? "is-editable" : "is-suggest"}`}
    >
      <button
        ref={triggerRef}
        type="button"
        className="arbor-select-trigger"
        data-testid="select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${label}: ${shown.length ? shown.join(", ") : "empty"}${canEdit ? "" : " — suggest a change"}`}
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            openMenu();
          }
        }}
      >
        <SelectPills values={shown} options={options} budget={budget} />
      </button>
      {pop && createPortal(pop, document.body)}
    </div>
  );
}
