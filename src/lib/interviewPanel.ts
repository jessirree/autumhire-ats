// Pure panel and score logic for interviews (Wave I batch I3: INT-3, C11,
// C12, C13). No Firestore here, so tests/interviewPanel.test.ts covers it
// without an emulator; interviewService.ts and the pages feed it loaded data.
import type { Interview, PanelScore } from '../services/interviewService';

/** A submitted score, marked with whether its author is still on the panel (C11). */
export interface PanelScoreWithStatus extends PanelScore {
  /** True when the author has been removed from the panel since; the score still counts. */
  former: boolean;
}

/**
 * Every submitted score, current panel members first, each flagged
 * `former` when its author is no longer on the panel. Removing someone keeps
 * their score (C11); re-adding them makes it current again, because this is
 * worked out from the panel as it is now, not stored on the score.
 */
export function scoresWithPanelStatus(interview: Pick<Interview, 'scores' | 'panelIds'>): PanelScoreWithStatus[] {
  const active = new Set(interview.panelIds);
  const rows = (interview.scores ?? []).map((s) => ({ ...s, former: !active.has(s.panelistId) }));
  return [...rows.filter((r) => !r.former), ...rows.filter((r) => r.former)];
}

/**
 * The staff who could still be added: everyone not already on the panel,
 * except the person doing the adding (firestore.rules refuses adding
 * yourself, INT-3), by name.
 */
export function addablePanelMembers<T extends { id: string; name: string }>(
  staff: T[],
  panel: Pick<Interview, 'panelIds'>,
  currentUserId: string | undefined
): T[] {
  const on = new Set(panel.panelIds);
  return staff
    .filter((s) => !on.has(s.id) && s.id !== currentUserId)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * G6 merge of the two places a score has lived: one document per panelist in
 * the scores subcollection, and (on interviews from before G6) an array on
 * the parent. A panelist's subcollection document wins; their legacy entry
 * counts only when they have none. Not "prefer the subcollection unless it is
 * empty": that would drop every legacy score the moment one panelist saved
 * through the subcollection. Each panelist is counted once, even if the
 * legacy array (rewritten whole by the pre-G6 code) holds them twice.
 *
 * A legacy entry with no panelistId cannot be matched to anyone, so each is
 * its own score, keyed legacy-unkeyed-<n> (n counts unkeyed entries in array
 * order): the id scripts/migrate-interview-staff-fields.cjs gives it in the
 * subcollection, so a migrated copy wins here like any other (audit I3 #9).
 */
export function mergePanelScores(fromSubcollection: PanelScore[], legacy: PanelScore[] | undefined): PanelScore[] {
  const seen = new Set(fromSubcollection.map((s) => s.panelistId));
  let unkeyed = 0;
  const legacyRemainder: PanelScore[] = [];
  for (const entry of legacy ?? []) {
    const s = entry.panelistId ? entry : { ...entry, panelistId: `legacy-unkeyed-${unkeyed++}` };
    if (seen.has(s.panelistId)) continue;
    seen.add(s.panelistId);
    legacyRemainder.push(s);
  }
  return [...fromSubcollection, ...legacyRemainder];
}

/**
 * C12: the mean of every submitted score, current and former panel members
 * alike, to one decimal place. null when nobody has scored: never 0, never
 * NaN. A score that is not a finite number is not counted (the rule only
 * accepts numbers 0-100, but a hand-edited legacy array is not checked).
 * Callers pass the merged list (getInterviews() and friends merge it when
 * asked for `{ scores: true }`), so a panelist is counted once.
 */
export function averageScore(scores: Pick<PanelScore, 'score'>[]): number | null {
  const valid = scores.filter((s) => typeof s.score === 'number' && Number.isFinite(s.score));
  if (valid.length === 0) return null;
  return Math.round((valid.reduce((sum, s) => sum + s.score, 0) / valid.length) * 10) / 10;
}

export interface PanelAverage {
  average: number | null;
  /** How many panelists' scores the average is over. */
  count: number;
}

export function panelAverage(scores: Pick<PanelScore, 'score'>[]): PanelAverage {
  const average = averageScore(scores);
  return { average, count: average === null ? 0 : scores.filter((s) => typeof s.score === 'number' && Number.isFinite(s.score)).length };
}

/** "68 from 4 panelists", "75 from 1 panelist", or "Not scored". */
export function formatPanelAverage({ average, count }: PanelAverage): string {
  if (average === null) return 'Not scored';
  return `${average} from ${count} panelist${count === 1 ? '' : 's'}`;
}

/** C13: one panel member's score and comment on one interview, for the job report. */
export interface PanelCommentRow {
  candidateName: string;
  /** The interview's scheduled start (datetime-local string, as stored). */
  interviewAt: string;
  panelistName: string;
  /** True when they have since been removed from the panel (C11). */
  formerMember: boolean;
  /**
   * null when the stored score is not a finite number: the rule only accepts
   * numbers, but a hand-edited legacy array is not checked, and one bad cell
   * must not stop the whole export (write-excel-file throws on a non-number
   * in a Number cell; audit I3 #8). Not counted in averageScore either.
   */
  score: number | null;
  comment: string;
  /** When the score was saved; null for a legacy entry that never recorded it. */
  recordedAt: Date | null;
}

function toDateOrNull(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const maybe = value as { toDate?: () => Date } | null | undefined;
  return typeof maybe?.toDate === 'function' ? maybe.toDate() : null;
}

/**
 * C13: every submitted panel score with its comment, across the given
 * interviews, from the same resolved scores the screens use (pass interviews
 * from getInterviewsForJob(), which merges the subcollection and the legacy
 * array). Ordered by candidate, then interview time, then current panel
 * members before former ones. A score with no comment is still a row: the
 * score itself is part of the panel's record.
 */
export function buildPanelCommentRows(
  interviews: Pick<Interview, 'candidateName' | 'scheduledAt' | 'scores' | 'panelIds'>[]
): PanelCommentRow[] {
  const sorted = [...interviews].sort(
    (a, b) => a.candidateName.localeCompare(b.candidateName) || a.scheduledAt.localeCompare(b.scheduledAt)
  );
  return sorted.flatMap((iv) =>
    scoresWithPanelStatus(iv).map((s) => ({
      candidateName: iv.candidateName,
      interviewAt: iv.scheduledAt,
      panelistName: typeof s.panelistName === 'string' ? s.panelistName : '',
      formerMember: s.former,
      score: typeof s.score === 'number' && Number.isFinite(s.score) ? s.score : null,
      comment: typeof s.comments === 'string' ? s.comments : '',
      recordedAt: toDateOrNull(s.recordedAt),
    }))
  );
}

/**
 * After a save in the Manage dialog, the list reloads; the fresh copy of the
 * interview replaces the open one only if that interview is still the one
 * open. A slow reload must not reopen a closed dialog, or switch it from the
 * interview now open to the one saved earlier (carrying over the score draft
 * typed for the other one, audit I3 #7).
 */
export function refreshedIfStillOpen<T extends { id: string }>(open: T | null, fresh: T[], savedId: string): T | null {
  if (!open || open.id !== savedId) return open;
  return fresh.find((i) => i.id === savedId) ?? null;
}
