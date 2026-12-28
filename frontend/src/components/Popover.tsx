// Shared popover plumbing for the sheet's app bar and toolbar: one popover
// open at a time (the host owns which), closed by an outside press or Escape.

import { useEffect, useRef, type ReactNode, type RefObject } from "react";

export function useDismiss(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: () => void,
): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: Event) => {
      const el = ref.current;
      if (el && e.target instanceof Node && el.contains(e.target)) return;
      close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("touchstart", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("touchstart", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, open]);
}

// A toolbar trigger + floating panel. Still a <details>/<summary> pair (the
// existing testids and e2e locators address it that way), but `open` is
// controlled by the host so only one popover shows at a time.
export function ToolbarPopover({
  testId,
  label,
  icon,
  className,
  open,
  onOpenChange,
  children,
}: {
  testId: string;
  label: ReactNode;
  icon?: ReactNode;
  className?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}): JSX.Element {
  const ref = useRef<HTMLDetailsElement | null>(null);
  useDismiss(ref, open, () => onOpenChange(false));
  return (
    <details
      className={`arbor-view-disclosure${className ? ` ${className}` : ""}`}
      data-testid={testId}
      open={open}
      ref={ref}
    >
      <summary
        className="arbor-tb-btn"
        aria-expanded={open}
        onClick={(e) => {
          e.preventDefault();
          onOpenChange(!open);
        }}
      >
        {icon}
        <span>{label}</span>
        <ChevronDownIcon />
      </summary>
      {children}
    </details>
  );
}

export function ChevronDownIcon(): JSX.Element {
  return (
    <svg
      className="arbor-caret"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
