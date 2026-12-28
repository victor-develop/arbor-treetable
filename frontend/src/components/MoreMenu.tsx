// The app bar's "⋯" menu: the occasional sheet/admin actions (Settings, Data,
// Agent tokens, Roles, Act as…) behind one button instead of a row of equals.

import { Fragment, useRef } from "react";
import { MoreIcon } from "./icons";
import { useDismiss } from "./Popover";

export type MoreMenuItem = {
  key: string;
  label: string;
  section: string;
  testId: string;
  onSelect: () => void;
  // Count shown beside the label (hidden when 0).
  badge?: number;
  title?: string;
};

export function MoreMenu({
  items,
  open,
  onOpenChange,
}: {
  items: MoreMenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  useDismiss(ref, open, () => onOpenChange(false));
  const attention = items.reduce((n, i) => n + (i.badge ?? 0), 0);
  const sections = items.reduce<string[]>(
    (acc, i) => (acc.includes(i.section) ? acc : [...acc, i.section]),
    [],
  );
  return (
    <div className="arbor-more" ref={ref}>
      <button
        type="button"
        className="arbor-ibtn"
        data-testid="more-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More"
        title="Sheet settings, import/export, tokens, admin"
        onClick={() => onOpenChange(!open)}
      >
        <MoreIcon size={16} />
        {attention > 0 && <span className="arbor-dot" data-testid="more-menu-attention" aria-hidden />}
      </button>
      {open && (
        <div className="arbor-menu" role="menu" data-testid="more-menu">
          {sections.map((section, si) => (
            <Fragment key={section}>
              {si > 0 && <div className="arbor-menu-sep" role="separator" />}
              <div className="arbor-menu-section">{section}</div>
              {items
                .filter((i) => i.section === section)
                .map((i) => (
                  <button
                    key={i.key}
                    type="button"
                    role="menuitem"
                    className="arbor-menu-item"
                    data-testid={i.testId}
                    title={i.title}
                    onClick={() => {
                      onOpenChange(false);
                      i.onSelect();
                    }}
                  >
                    <span>{i.label}</span>
                    {i.badge ? <span className="arbor-count arbor-count-badge">{i.badge}</span> : null}
                  </button>
                ))}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
