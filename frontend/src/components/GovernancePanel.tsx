// Consolidated Governance inbox (SPEC P1). One panel, three tabs — Change
// Requests / Notifications / Delegations — replacing the three stacked sections
// that used to fight for the prime post-table slot. The panel owns ONLY tab
// selection; each tab's body is supplied by the host as a ReactNode slot, so the
// existing ChangeRequestPanel list, NotificationItem list, and DelegationControl
// render UNCHANGED inside (this panel re-derives no governance state).
//
// Default active tab = the first tab whose count > 0, preferring Change
// Requests; if every count is zero the body collapses to one quiet line while
// the tab strip still renders. Only the active tab's slot is mounted (inactive
// slots are not rendered at all — so e2e must click the tab first; handled in
// the e2e-update step).

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type GovernanceTabKey =
  | "changeRequests"
  | "notifications"
  | "delegations"
  | "activity";

export function GovernancePanel({
  changeRequestCount,
  notificationCount,
  delegationCount,
  activityCount,
  activityHasMore = false,
  changeRequests,
  notifications,
  delegations,
  activity,
  embedded = false,
  selectTab,
  selectSignal,
}: {
  changeRequestCount: number;
  notificationCount: number;
  delegationCount: number;
  // Count badge for the Activity tab: the number of loaded history events. Subtle
  // metadata only — Activity is history, not a queue, so it never drives the
  // default-tab rule nor keeps a "pending" state alive (see allZero below).
  activityCount: number;
  // True when older history events remain unloaded — the Activity badge then reads
  // "N+" so the count is honestly a lower bound, not a total.
  activityHasMore?: boolean;
  // already-built content nodes; only the active one is mounted
  changeRequests: ReactNode;
  notifications: ReactNode;
  delegations: ReactNode;
  // Activity tab body: the change-history timeline. Always provided by the host
  // (an always-mounted slot keeps the panel reachable), or null to hide the tab.
  activity: ReactNode;
  // Inside the side panel's Requests tab: never collapse to the quiet line or
  // the compact strip — the panel itself is the "open" gesture.
  embedded?: boolean;
  // Host-driven tab switch (e.g. a cell's pending dot focusing a CR): each new
  // `selectSignal` jumps to `selectTab` and counts as a user pick.
  selectTab?: GovernanceTabKey;
  selectSignal?: number;
}): JSX.Element {
  // Fixed order; CR first so it wins ties on default selection. Activity is LAST —
  // history sits after every actionable queue and never wins default focus.
  const tabs = useMemo(
    () =>
      [
        { key: "changeRequests" as const, label: "Change Requests", count: changeRequestCount, slot: changeRequests },
        { key: "notifications" as const, label: "Notifications", count: notificationCount, slot: notifications },
        { key: "delegations" as const, label: "Delegations", count: delegationCount, slot: delegations },
        {
          key: "activity" as const,
          label: "Activity",
          count: activityCount,
          // Honest lower-bound badge: "N+" while older history remains unloaded.
          badge: activityHasMore ? `${activityCount}+` : String(activityCount),
          slot: activity,
        },
      ].filter((t) => t.slot != null),
    [
      changeRequestCount,
      notificationCount,
      delegationCount,
      activityCount,
      activityHasMore,
      changeRequests,
      notifications,
      delegations,
      activity,
    ],
  );

  // Default = first ACTIONABLE tab with count>0 (CR preferred by order); fall back
  // to CR. Activity is history, not a queue, so it never wins default focus —
  // even when it is the only non-zero count, the panel stays on its CR fallback.
  const defaultKey = useMemo<GovernanceTabKey>(
    () => tabs.find((t) => t.key !== "activity" && t.count > 0)?.key ?? "changeRequests",
    [tabs],
  );
  const [active, setActive] = useState<GovernanceTabKey>(defaultKey);

  // The active tab FOLLOWS defaultKey as counts stream in (e.g. the CR list
  // loads after the snapshot already supplied a delegation), so the highest
  // priority queue with work always wins — UNTIL the user manually picks a tab,
  // after which their choice is permanent and auto-sync stops for good.
  const userPicked = useRef(false);
  useEffect(() => {
    if (!userPicked.current) {
      setActive(defaultKey);
    }
  }, [defaultKey]);
  useEffect(() => {
    if (selectSignal && selectTab) {
      userPicked.current = true;
      setActive(selectTab);
    }
  }, [selectSignal, selectTab]);

  // Collapse to the quiet line only when there is genuinely nothing to act on AND
  // no always-on slot to reach. A provided activity slot keeps the panel reachable
  // so the change history is always one click away. Activity does NOT add to any
  // count — it is history, not a queue — so it never forces a phantom "pending"
  // state, it only blocks the collapse.
  const allZero =
    !embedded &&
    changeRequestCount === 0 &&
    notificationCount === 0 &&
    delegationCount === 0 &&
    activity == null;
  const activeTab = tabs.find((t) => t.key === active) ?? tabs[0];
  // Nothing queued (history aside): stay a slim tab strip so an almost-empty
  // sheet isn't dominated by empty inboxes. Picking a tab opens it.
  const [expanded, setExpanded] = useState(false);
  const quiet =
    !allZero && changeRequestCount === 0 && notificationCount === 0 && delegationCount === 0;
  const compact = !embedded && quiet && !expanded;

  return (
    <section
      className={`arbor-governance${allZero ? " is-collapsed" : ""}${compact ? " is-compact" : ""}${
        embedded ? " is-embedded" : ""
      }`}
      data-testid="governance-panel"
      data-active-tab={active}
      data-collapsed={allZero}
      data-compact={compact}
    >
      <div className="arbor-governance-tabs" role="tablist" data-testid="governance-tabs">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={active === t.key}
            className={`arbor-governance-tab${active === t.key ? " is-active" : ""}${
              t.count === 0 ? " is-zero" : ""
            }`}
            data-testid={`governance-tab-${t.key}`}
            data-count={t.count}
            onClick={() => {
              userPicked.current = true;
              setExpanded(true);
              setActive(t.key);
            }}
          >
            {t.label}
            {t.count > 0 && (
              <span className="arbor-count">{"badge" in t ? t.badge : t.count}</span>
            )}
          </button>
        ))}
      </div>

      {compact ? null : allZero ? (
        // Entire inbox collapses to a slim header bar + one quiet line.
        <p className="arbor-governance-empty" data-testid="governance-empty">
          No pending governance
        </p>
      ) : (
        // Always mount the active tab's slot (even at count 0) — each slot renders
        // its OWN empty state (e.g. "No open change requests"), and the Change
        // Requests slot also hosts the bulk-action bar whose post-run summary must
        // survive the queue draining to zero. The panel owns tab selection only,
        // never a tab's empty rendering.
        <div
          className="arbor-governance-body"
          role="tabpanel"
          data-testid={`governance-body-${activeTab.key}`}
        >
          {activeTab.slot}
        </div>
      )}
    </section>
  );
}
