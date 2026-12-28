// Select-option pill colors. Well-known status / priority words get a semantic
// tone; anything else hashes (FNV-1a) into a small palette, so the same option
// always gets the same color on every row, sheet and session.

export type PillTone = "gray" | "blue" | "green" | "amber" | "red" | "purple" | "teal" | "pink";

const SEMANTIC: Record<string, PillTone> = {};
const add = (tone: PillTone, words: string[]) => {
  for (const w of words) SEMANTIC[w] = tone;
};
add("green", ["done", "complete", "completed", "shipped", "launched", "resolved", "closed", "approved", "live"]);
add("red", ["blocked", "stuck", "failed", "p0", "critical", "urgent"]);
add("blue", ["in progress", "doing", "active", "started", "ongoing", "wip", "in review", "review"]);
add("amber", ["at risk", "on hold", "paused", "waiting", "p1", "high"]);
add("gray", ["not started", "todo", "to do", "backlog", "new", "open", "planned", "p2", "p3", "low"]);

// Hash targets avoid red/green so an arbitrary value never reads as a verdict.
const HASHED: PillTone[] = ["blue", "teal", "purple", "pink", "amber", "gray"];

function normalize(option: string): string {
  return option.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function pillTone(option: string): PillTone {
  const key = normalize(option);
  return SEMANTIC[key] ?? HASHED[hashString(key) % HASHED.length];
}
