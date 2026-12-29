// "Who else is viewing this sheet": a compact avatar stack for the app bar.
// The list comes from the server (client.sheetViewers) and already passed the
// sheet's read gate; this component only renders it, minus the viewer.

const MAX_SHOWN = 3;

// Mid-saturation fills that all keep white initials above 4.5:1 contrast.
const PALETTE = [
  "#1f6f4a",
  "#1565c0",
  "#6d28d9",
  "#ad1457",
  "#b45309",
  "#00695c",
  "#4e5ba6",
  "#8e3b2f",
];

export function colorFor(user: string): string {
  let h = 0;
  for (let i = 0; i < user.length; i++) h = (h * 31 + user.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function initialsFor(user: string): string {
  const local = user.split("@")[0] || user;
  const parts = local.split(/[._\-+\s]+/).filter(Boolean);
  const letters =
    parts.length >= 2 ? parts[0][0] + parts[1][0] : (parts[0] ?? local).slice(0, 2);
  return letters.toUpperCase() || "?";
}

export function PresenceStack({
  viewers,
  self,
}: {
  viewers: string[];
  self?: string | null;
}) {
  const others = viewers.filter((u) => u !== self);
  if (others.length === 0) return null;
  const shown = others.slice(0, MAX_SHOWN);
  const overflow = others.length - shown.length;
  const label = `Also viewing: ${others.join(", ")}`;
  return (
    <div
      className="arbor-presence"
      data-testid="presence-stack"
      role="group"
      aria-label={label}
      title={label}
    >
      {shown.map((u) => (
        <span
          key={u}
          className="arbor-presence-avatar"
          data-testid="presence-avatar"
          data-user={u}
          style={{ background: colorFor(u) }}
          aria-hidden="true"
        >
          {initialsFor(u)}
        </span>
      ))}
      {overflow > 0 && (
        <span
          className="arbor-presence-avatar is-overflow"
          data-testid="presence-overflow"
          aria-hidden="true"
        >
          +{overflow}
        </span>
      )}
    </div>
  );
}
