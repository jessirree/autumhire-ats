// Video interviews (Wave 3): small pure helpers for wording. No React.

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

/** "30" when every value is the same, "15-30" otherwise. */
export function rangeLabel(values: readonly number[]): string {
  if (values.length === 0) return '0';
  const min = Math.min(...values);
  const max = Math.max(...values);
  return min === max ? String(min) : `${min}–${max}`;
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "closes today", "closes tomorrow", "closes in 3 days", or "has closed". Calendar days, in the candidate's time zone. */
export function closesPhrase(expiresAtIso: string, now: Date = new Date()): string {
  const end = new Date(expiresAtIso);
  if (Number.isNaN(end.getTime())) return 'closes soon';
  if (end.getTime() <= now.getTime()) return 'has closed';
  const days = Math.round((startOfDay(end) - startOfDay(now)) / 86_400_000);
  if (days <= 0) return 'closes today';
  if (days === 1) return 'closes tomorrow';
  return `closes in ${days} days`;
}

export function deadlineDate(expiresAtIso: string): string {
  const end = new Date(expiresAtIso);
  if (Number.isNaN(end.getTime())) return '';
  return end.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
