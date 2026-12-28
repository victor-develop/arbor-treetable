// The sheet page's one right-side panel: Requests (change requests, plus the
// notification and delegation queues), Activity, Agent and — once a cell's
// comment affordance was used — Comments. The host owns open/tab state and
// builds every body; this component owns the chrome (tablist, close, Escape).
// At ≥1440px it pushes the grid; below that it overlays it (styles.css).
//
// The Agent body stays mounted while hidden so its transcript survives tab
// switches and close/reopen, as the old floating dock did.

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { XIcon } from "./icons";

export type SidePanelTab = "requests" | "activity" | "agent" | "comments";

const LABELS: Record<SidePanelTab, string> = {
  requests: "Requests",
  activity: "Activity",
  agent: "Agent",
  comments: "Comments",
};

const STORAGE_KEY = "arbor.sidePanel";

// Last open state + tab, per browser session.
export function loadPanelState(): { open: boolean; tab: SidePanelTab } {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const v = raw ? (JSON.parse(raw) as { open?: unknown; tab?: unknown }) : null;
    const tab = v?.tab;
    const ok = tab === "requests" || tab === "activity" || tab === "agent";
    return { open: v?.open === true && ok, tab: ok ? (tab as SidePanelTab) : "requests" };
  } catch {
    return { open: false, tab: "requests" };
  }
}

export function savePanelState(open: boolean, tab: SidePanelTab): void {
  try {
    // Comments needs a cell, which a reload doesn't have.
    const t = tab === "comments" ? "requests" : tab;
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ open, tab: t }));
  } catch {
    // storage unavailable (private mode) — just don't remember
  }
}

export function SidePanel({
  open,
  tab,
  onTabChange,
  onClose,
  requestCount,
  requests,
  activity,
  agent,
  comments,
}: {
  open: boolean;
  tab: SidePanelTab;
  onTabChange: (tab: SidePanelTab) => void;
  onClose: () => void;
  requestCount: number;
  requests: ReactNode;
  activity: ReactNode;
  agent: ReactNode;
  // null hides the Comments tab (no cell picked yet).
  comments: ReactNode | null;
}): JSX.Element {
  const tabs: SidePanelTab[] = ["requests", "activity", "agent"];
  if (comments != null) tabs.push("comments");
  const active = tabs.includes(tab) ? tab : "requests";
  const tabRefs = useRef<Partial<Record<SidePanelTab, HTMLButtonElement | null>>>({});

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = tabs.indexOf(active);
    let next: SidePanelTab | null = null;
    if (e.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
    if (e.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
    if (e.key === "Home") next = tabs[0];
    if (e.key === "End") next = tabs[tabs.length - 1];
    if (!next) return;
    e.preventDefault();
    onTabChange(next);
    tabRefs.current[next]?.focus();
  };

  const body = (k: SidePanelTab): ReactNode =>
    k === "requests" ? requests : k === "activity" ? activity : k === "agent" ? agent : comments;

  return (
    <aside
      className="arbor-side-panel"
      role="complementary"
      aria-label="Sheet panel"
      data-testid="side-panel"
      data-tab={active}
      hidden={!open}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="arbor-side-head">
        <div className="arbor-side-tabs" role="tablist" aria-label="Panel sections">
          {tabs.map((k) => (
            <button
              key={k}
              ref={(el) => {
                tabRefs.current[k] = el;
              }}
              type="button"
              role="tab"
              id={`side-tab-${k}`}
              aria-selected={active === k}
              aria-controls={`side-tabpanel-${k}`}
              tabIndex={active === k ? 0 : -1}
              className={`arbor-side-tab${active === k ? " is-active" : ""}`}
              data-testid={`side-tab-${k}`}
              onClick={() => onTabChange(k)}
              onKeyDown={onTabKey}
            >
              {LABELS[k]}
              {k === "requests" && requestCount > 0 && (
                <span className="arbor-soft-badge">{requestCount}</span>
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="arbor-side-close"
          data-testid="side-panel-close"
          aria-label="Close panel"
          title="Close (Esc)"
          onClick={onClose}
        >
          <XIcon size={16} />
        </button>
      </div>
      {tabs.map((k) =>
        k === "agent" || k === active ? (
          <div
            key={k}
            role="tabpanel"
            id={`side-tabpanel-${k}`}
            aria-labelledby={`side-tab-${k}`}
            className={`arbor-side-body is-${k}`}
            data-testid={`side-body-${k}`}
            hidden={k !== active}
          >
            {body(k)}
          </div>
        ) : null,
      )}
    </aside>
  );
}
