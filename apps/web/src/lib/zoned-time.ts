/**
 * Wall-clock time in a fixed IANA zone, independent of the browser's own zone (ARENA-007: the
 * tracking zone is set once; a lapse time is entered and shown in it, as the server dates it).
 */
function parts(ms: number, zone: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(ms)) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return out;
}

/** The zone's UTC offset at instant `ms`, in ms (Asia/Riyadh → +3 h). */
function offsetAt(ms: number, zone: string): number {
  const p = parts(ms, zone);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DDTHH:mm` (a datetime-local value) of instant `ms` in `zone`. */
export function wallTime(ms: number, zone: string): string {
  const p = parts(ms, zone);
  return `${p.year}-${pad(p.month!)}-${pad(p.day!)}T${pad(p.hour!)}:${pad(p.minute!)}`;
}

/** `YYYY-MM-DD` of instant `ms` in `zone`. */
export function wallDate(ms: number, zone: string): string {
  return wallTime(ms, zone).slice(0, 10);
}

/**
 * The instant a `YYYY-MM-DDTHH:mm` wall time names in `zone`. A time skipped by a DST jump resolves
 * forward by the gap; a repeated time resolves to its first occurrence. Null when malformed.
 */
export function zonedToInstant(wall: string, zone: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(wall);
  if (!m) return null;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (Number.isNaN(guess)) return null;
  // The offsets in force a day either side cover both sides of any DST change that night.
  const candidates = [-86_400_000, 0, 86_400_000].map((d) => guess - offsetAt(guess + d, zone));
  const exact = candidates.filter((ms) => wallTime(ms, zone) === wall);
  // Two match in a repeated hour (take the first); none match in a skipped one (move forward).
  return exact.length ? Math.min(...exact) : Math.max(...candidates);
}
