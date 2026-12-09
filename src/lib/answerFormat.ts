// Display and export helpers for pre-screening answers (client request C4:
// a "date" question type). A date answer is stored as the browser's
// <input type="date"> value, "YYYY-MM-DD", with no time and no time zone.
// Everything here treats it as a calendar date in UTC so it never shifts by
// a day for a viewer east or west of Greenwich (Nairobi is UTC+3).
import type { ScreeningQuestion } from '../services/jobService';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The calendar date an answer names, as a Date at 00:00 UTC; null when the
 * text is not a real YYYY-MM-DD date (e.g. "2026-02-30", "", "next week").
 */
export function dateAnswerToUtcDate(answer: string | null | undefined): Date | null {
  const m = ISO_DATE.exec((answer ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  // Reject roll-overs: Date.UTC(2026, 1, 30) silently becomes 2 March.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date;
}

/** "2026-12-09" -> "9 Dec 2026". Anything that is not a valid date is returned as-is. */
export function formatDateAnswer(answer: string | null | undefined): string {
  const date = dateAnswerToUtcDate(answer);
  if (!date) return answer ?? '';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** What a person reads for an answer, given its question's type (when known). */
export function formatAnswerForDisplay(
  type: ScreeningQuestion['type'] | undefined,
  answer: string | null | undefined
): string {
  if (type === 'date') return formatDateAnswer(answer);
  return answer ?? '';
}
