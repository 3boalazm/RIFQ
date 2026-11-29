/**
 * Pure rules of the therapist report (ARENA-011, contract 0.14.0-draft, D48): the 28-day tracking
 * summary and the top triggers. The window, the "occurredAt ≤ now" rule and the trigger tie-breaks
 * are the /insights ones (`insight-rules.ts`), applied to the same rows.
 */

export interface ReportCheckIn {
  occurredAt: Date;
  localDate: string;
  craving: number;
  mood: number;
  triggerKeys: string[];
  versionId: string;
}

export interface ReportLapse {
  occurredAt: Date;
  localDate: string;
  triggerKey: string;
  versionId: string;
}

export interface TriggerCount {
  key: string;
  mentions: number;
  /** The newest record naming the key (fallback title source); equal instants: greater versionId. */
  source: { versionId: string; occurredAt: Date };
}

/** Mean to one decimal; null for no values. */
export function mean1(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return Math.round((sum / values.length) * 10) / 10;
}

/** The most mentioned trigger keys (lapse triggerKey + check-in triggerKeys), most first, ties by key. */
export function topTriggers(
  checkIns: ReportCheckIn[],
  lapses: ReportLapse[],
  limit = 3,
): TriggerCount[] {
  const counts = new Map<string, TriggerCount>();
  const mention = (key: string, versionId: string, occurredAt: Date) => {
    const current = counts.get(key);
    if (!current) {
      counts.set(key, { key, mentions: 1, source: { versionId, occurredAt } });
      return;
    }
    current.mentions += 1;
    const at = occurredAt.getTime();
    const was = current.source.occurredAt.getTime();
    if (at > was || (at === was && versionId > current.source.versionId)) {
      current.source = { versionId, occurredAt };
    }
  };
  for (const lapse of lapses) mention(lapse.triggerKey, lapse.versionId, lapse.occurredAt);
  for (const checkIn of checkIns)
    for (const key of checkIn.triggerKeys) mention(key, checkIn.versionId, checkIn.occurredAt);
  return [...counts.values()]
    .sort((a, b) => b.mentions - a.mentions || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, limit);
}

/** The 28-day tracking numbers of the report (streak counters come from the /tracking rules). */
export function trackingSummary(checkIns: ReportCheckIn[], lapses: ReportLapse[]) {
  return {
    checkIns: checkIns.length,
    meanCraving: mean1(checkIns.map((row) => row.craving)),
    meanMood: mean1(checkIns.map((row) => row.mood)),
    lapses: lapses.length,
    lapseDays: new Set(lapses.map((row) => row.localDate)).size,
  };
}
