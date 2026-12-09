import { describe, it, expect } from 'vitest';
import {
  addablePanelMembers,
  refreshedIfStillOpen,
  averageScore,
  buildPanelCommentRows,
  formatPanelAverage,
  mergePanelScores,
  panelAverage,
  scoresWithPanelStatus,
} from '../src/lib/interviewPanel';
import type { PanelScore } from '../src/services/interviewService';

const s = (panelistId: string, score: number, comments = ''): PanelScore => ({
  panelistId,
  panelistName: panelistId.toUpperCase(),
  score,
  comments,
});

describe('averageScore (C12, REL-1)', () => {
  it('is null for no scores: not 0, not NaN', () => {
    expect(averageScore([])).toBeNull();
    expect(formatPanelAverage(panelAverage([]))).toBe('Not scored');
  });

  it('is the score itself for one panelist', () => {
    expect(averageScore([s('a', 68)])).toBe(68);
    expect(formatPanelAverage(panelAverage([s('a', 68)]))).toBe('68 from 1 panelist');
  });

  it('counts current and former panel members alike', () => {
    const interview = { scores: [s('a', 60), s('b', 80), s('gone', 70), s('c', 62)], panelIds: ['a', 'b', 'c'] };
    // The former member's score is flagged but still in the list the average reads.
    expect(scoresWithPanelStatus(interview).find((x) => x.panelistId === 'gone')?.former).toBe(true);
    expect(averageScore(interview.scores)).toBe(68);
    expect(formatPanelAverage(panelAverage(interview.scores))).toBe('68 from 4 panelists');
  });

  it('counts a panelist once when they have both a legacy entry and a subcollection document', () => {
    const merged = mergePanelScores([s('a', 90)], [s('a', 10), s('b', 70)]);
    expect(merged.map((x) => [x.panelistId, x.score])).toEqual([['a', 90], ['b', 70]]);
    expect(averageScore(merged)).toBe(80);
    expect(panelAverage(merged).count).toBe(2);
  });

  it('keeps legacy scores from panelists who have not used the subcollection', () => {
    // Not "prefer the subcollection unless empty": b's legacy score survives a's new save.
    expect(mergePanelScores([s('a', 50)], [s('b', 70)]).map((x) => x.panelistId)).toEqual(['a', 'b']);
    expect(mergePanelScores([], undefined)).toEqual([]);
  });

  it('keeps every legacy entry with no panelistId as its own score, keyed as the migration keys it (audit I3 #9)', () => {
    const ghost = (score: number) => ({ panelistName: 'Ghost', score, comments: '' }) as PanelScore;
    const merged = mergePanelScores([], [s('a', 90), ghost(50), ghost(40)]);
    expect(merged.map((x) => x.panelistId)).toEqual(['a', 'legacy-unkeyed-0', 'legacy-unkeyed-1']);
    expect(panelAverage(merged)).toEqual({ average: 60, count: 3 });
    // Once migrated, the subcollection copy wins and nothing is counted twice.
    const migrated = mergePanelScores([{ ...ghost(55), panelistId: 'legacy-unkeyed-0' }], [ghost(50), ghost(40)]);
    expect(migrated.map((x) => [x.panelistId, x.score])).toEqual([['legacy-unkeyed-0', 55], ['legacy-unkeyed-1', 40]]);
  });

  it('counts a panelist once when the legacy array holds them twice', () => {
    const merged = mergePanelScores([], [s('a', 40), s('a', 60), s('b', 80)]);
    expect(merged.map((x) => x.panelistId)).toEqual(['a', 'b']);
    expect(averageScore(merged)).toBe(60);
  });

  it('rounds to one decimal place', () => {
    expect(averageScore([s('a', 70), s('b', 71), s('c', 71)])).toBe(70.7);
  });

  it('ignores a score that is not a finite number instead of returning NaN', () => {
    const junk = { ...s('x', 0), score: Number.NaN };
    const text = { ...s('y', 0), score: '90' as unknown as number };
    expect(averageScore([s('a', 50), junk, text])).toBe(50);
    expect(panelAverage([junk]).average).toBeNull();
    expect(panelAverage([s('a', 50), junk]).count).toBe(1);
  });

  it('treats a 0 score as a real score, not as unscored', () => {
    expect(averageScore([s('a', 0)])).toBe(0);
    expect(formatPanelAverage(panelAverage([s('a', 0), s('b', 50)]))).toBe('25 from 2 panelists');
  });
});

describe('scoresWithPanelStatus (C11)', () => {
  it('lists current members first and flags removed members as former', () => {
    const rows = scoresWithPanelStatus({ scores: [s('gone', 10), s('a', 20)], panelIds: ['a'] });
    expect(rows.map((r) => [r.panelistId, r.former])).toEqual([['a', false], ['gone', true]]);
  });

  it('a re-added member is current again', () => {
    expect(scoresWithPanelStatus({ scores: [s('back', 50)], panelIds: ['back'] })[0].former).toBe(false);
  });
});

describe('addablePanelMembers (C11)', () => {
  it('offers only staff not already on the panel, and never the person adding, by name', () => {
    const staff = [{ id: 'z', name: 'Zed' }, { id: 'a', name: 'Amy' }, { id: 'on', name: 'On Panel' }, { id: 'me', name: 'Me' }];
    expect(addablePanelMembers(staff, { panelIds: ['on'] }, 'me').map((m) => m.id)).toEqual(['a', 'z']);
  });
});

describe('buildPanelCommentRows (C13)', () => {
  const when = new Date('2027-05-02T09:30:00Z');
  const interviews = [
    {
      candidateName: 'Zainab Ali',
      scheduledAt: '2027-05-01T10:00',
      panelIds: ['a'],
      scores: [{ ...s('gone', 40, 'Left the panel'), recordedAt: when }, s('a', 80, 'Strong')],
    },
    {
      candidateName: 'Asha Wanjiru',
      scheduledAt: '2027-05-03T10:00',
      panelIds: ['a'],
      // Firestore Timestamp shape, and a legacy entry with no comment or date.
      scores: [{ ...s('a', 70, 'Good'), recordedAt: { toDate: () => when } as unknown as Date }, s('b', 50)],
    },
    { candidateName: 'Asha Wanjiru', scheduledAt: '2027-04-01T10:00', panelIds: ['a'], scores: [] },
  ];

  it('one row per submitted score, by candidate then interview time, current members first', () => {
    const rows = buildPanelCommentRows(interviews);
    expect(rows.map((r) => [r.candidateName, r.panelistName, r.formerMember, r.score, r.comment])).toEqual([
      ['Asha Wanjiru', 'A', false, 70, 'Good'],
      ['Asha Wanjiru', 'B', true, 50, ''],
      ['Zainab Ali', 'A', false, 80, 'Strong'],
      ['Zainab Ali', 'GONE', true, 40, 'Left the panel'],
    ]);
  });

  it('carries the interview time and the date the score was saved, or null when there is none', () => {
    const rows = buildPanelCommentRows(interviews);
    expect(rows[0].interviewAt).toBe('2027-05-03T10:00');
    expect(rows[0].recordedAt?.toISOString()).toBe(when.toISOString());
    expect(rows[1].recordedAt).toBeNull();
    expect(rows[3].recordedAt?.toISOString()).toBe(when.toISOString());
  });

  it('is empty when no interview has a score', () => {
    expect(buildPanelCommentRows([interviews[2]])).toEqual([]);
    expect(buildPanelCommentRows([])).toEqual([]);
  });
});

describe('refreshedIfStillOpen (audit I3 #7)', () => {
  const a = { id: 'A', v: 1 };
  const b = { id: 'B', v: 1 };
  const fresh = [{ id: 'A', v: 2 }, { id: 'B', v: 2 }];

  it('replaces the open interview with its fresh copy', () => {
    expect(refreshedIfStillOpen(a, fresh, 'A')).toEqual({ id: 'A', v: 2 });
  });
  it('leaves a different interview open, untouched, when an earlier save reloads', () => {
    expect(refreshedIfStillOpen(b, fresh, 'A')).toBe(b);
  });
  it('does not reopen a dialog that was closed', () => {
    expect(refreshedIfStillOpen(null, fresh, 'A')).toBeNull();
  });
  it('closes the dialog if the open interview no longer exists', () => {
    expect(refreshedIfStillOpen(a, [b], 'A')).toBeNull();
  });
});
