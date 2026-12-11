import { describe, it, expect } from 'vitest';
import type { VideoScoreEntry } from '../src/services/videoInterviewService';
import {
  VIDEO_STATUS_LABELS,
  ageFrom,
  blindCandidate,
  compareSort,
  deadlineDays,
  deadlineFrom,
  notAnsweredIds,
  overallFromPerQuestion,
  partialLabel,
  answerRestarts,
  restartLabel,
  RESTART_TIP,
  panelAverage,
  relativeDeadline,
  videoInterviewsBase,
  visiblePanelScores,
} from '../src/lib/videoReview';

const NOW = new Date('2026-12-11T10:00:00Z');

function entry(id: string, overall: number, scores: number[], submitted: boolean): VideoScoreEntry {
  return {
    panelistId: id,
    panelistName: id,
    perQuestion: scores.map((score, i) => ({ questionId: `q${i + 1}`, score, comments: '' })),
    overall,
    recommendation: 'recommended',
    comments: '',
    submitted,
    recordedAt: null as unknown as VideoScoreEntry['recordedAt'],
  };
}

describe('VI-4: blind mode masks the identifying fields', () => {
  const c = {
    interviewId: 'abc123xyz',
    name: 'Amina Otieno',
    email: 'amina@example.com',
    dateOfBirth: '1990-06-15',
    gender: 'Female',
    nationality: 'Kenyan',
    photoUrl: 'https://x/p.png',
  };
  it('VI-4: blind mode replaces the name with Candidate #SHORTID and drops everything else', () => {
    const v = blindCandidate(c, true, NOW);
    expect(v.name).toBe('Candidate #ABC123');
    expect(v.initials).toBe('#');
    expect(v.email).toBeUndefined();
    expect(v.age).toBeUndefined();
    expect(v.gender).toBeUndefined();
    expect(v.nationality).toBeUndefined();
    expect(v.photoUrl).toBeUndefined();
    expect(JSON.stringify(v)).not.toContain('Amina');
  });
  it('VI-4: blind off shows the real fields', () => {
    const v = blindCandidate(c, false, NOW);
    expect(v.name).toBe('Amina Otieno');
    expect(v.initials).toBe('AO');
    expect(v.age).toBe(36);
    expect(v.gender).toBe('Female');
    expect(v.nationality).toBe('Kenyan');
    expect(v.email).toBe('amina@example.com');
  });
  it('VI-4: ageFrom handles birthdays not yet reached, missing and unreadable dates', () => {
    expect(ageFrom('1990-12-11', NOW)).toBe(36);
    expect(ageFrom('1990-12-12', NOW)).toBe(35);
    expect(ageFrom(undefined, NOW)).toBeUndefined();
    expect(ageFrom('not a date', NOW)).toBeUndefined();
    expect(ageFrom('2999-01-01', NOW)).toBeUndefined();
  });
  it('VI-4: a short interview id still yields a label', () => {
    expect(blindCandidate({ interviewId: 'ab', name: 'X' }, true).name).toBe('Candidate #AB');
  });
});

describe('INT-3: score roll-up', () => {
  it('INT-3 (D-score 2026-12-11): roll-up is (mean - 1) / 4 x 100, rounded: 1-5 maps end to end onto 0-100', () => {
    expect(overallFromPerQuestion([1])).toBe(0); // the floor is 0, not 20
    expect(overallFromPerQuestion([1, 1, 1])).toBe(0);
    expect(overallFromPerQuestion([3, 3, 3])).toBe(50); // the true middle, not 60
    expect(overallFromPerQuestion([5, 5])).toBe(100);
    expect(overallFromPerQuestion([2])).toBe(25);
    expect(overallFromPerQuestion([4, 5])).toBe(88); // 87.5 rounds up
    expect(overallFromPerQuestion([4, 5, 5])).toBe(92); // 91.67
  });
  it('INT-3: score roll-up of nothing is 0', () => {
    expect(overallFromPerQuestion([])).toBe(0);
  });
});

describe('INT-3: panel average', () => {
  it('INT-3: panel average counts submitted entries only, overall rounded, questions to 1 decimal', () => {
    const avg = panelAverage([
      entry('a', 80, [4, 5, 3], true),
      entry('b', 61, [3, 3, 3], true),
      entry('c', 20, [1, 1, 1], false),
    ]);
    expect(avg.count).toBe(2);
    expect(avg.overall).toBe(71);
    expect(avg.perQuestion).toEqual({ q1: 3.5, q2: 4, q3: 3 });
  });
  it('INT-3: panel average of no submitted entries is null', () => {
    expect(panelAverage([])).toEqual({ overall: null, perQuestion: {}, count: 0 });
    expect(panelAverage([entry('a', 50, [3], false)]).overall).toBeNull();
  });
  it('INT-3: panel isolation shows nothing until this reviewer has submitted', () => {
    const all = [entry('me', 60, [3], false), entry('other', 90, [5], true)];
    expect(visiblePanelScores(all, 'me')).toEqual([]);
    expect(visiblePanelScores([entry('other', 90, [5], true)], 'me')).toEqual([]);
    expect(visiblePanelScores([], 'me')).toEqual([]);
  });
  it('INT-3: panel isolation reveals submitted entries once mine is submitted, never drafts', () => {
    const all = [entry('me', 60, [3], true), entry('other', 90, [5], true), entry('draft', 10, [1], false)];
    expect(visiblePanelScores(all, 'me').map((e) => e.panelistId)).toEqual(['me', 'other']);
  });
});

describe('VI-4: compare sort', () => {
  const cards = [
    { id: 'a', score: 3, submittedAtMs: 30 },
    { id: 'b', score: null, submittedAtMs: 10 },
    { id: 'c', score: 5, submittedAtMs: 20 },
    { id: 'd', score: 3, submittedAtMs: 5 },
  ];
  it('VI-4: compare sort by score is descending with unscored last', () => {
    expect(compareSort(cards, 'score', 1).map((c) => c.id)).toEqual(['c', 'd', 'a', 'b']);
  });
  it('VI-4: compare sort by submission time is ascending', () => {
    expect(compareSort(cards, 'submitted', 1).map((c) => c.id)).toEqual(['d', 'b', 'c', 'a']);
  });
  it('VI-4: compare sort random is stable for a seed, differs across seeds, and keeps every card', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: String(i), score: null, submittedAtMs: i }));
    const a = compareSort(many, 'random', 42).map((c) => c.id);
    const b = compareSort(many, 'random', 42).map((c) => c.id);
    const c = compareSort(many, 'random', 43).map((c) => c.id);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect([...a].sort()).toEqual(many.map((m) => m.id).sort());
  });
  it('VI-4: compare sort handles empty input and does not mutate', () => {
    expect(compareSort([], 'random', 1)).toEqual([]);
    const copy = [...cards];
    compareSort(cards, 'score', 1);
    expect(cards).toEqual(copy);
  });
});

describe('INT-2: deadline picker', () => {
  it('INT-2: deadline picker presets are 3, 7 and 14 days', () => {
    expect(deadlineDays('3', null)).toBe(3);
    expect(deadlineDays('7', null)).toBe(7);
    expect(deadlineDays('14', 99)).toBe(14);
  });
  it('INT-2: deadline picker custom accepts whole days 1 to 30 only', () => {
    expect(deadlineDays('custom', 1)).toBe(1);
    expect(deadlineDays('custom', 30)).toBe(30);
    expect(deadlineDays('custom', 0)).toBeNull();
    expect(deadlineDays('custom', 31)).toBeNull();
    expect(deadlineDays('custom', 2.5)).toBeNull();
    expect(deadlineDays('custom', null)).toBeNull();
    expect(deadlineDays('custom', Number.NaN)).toBeNull();
  });
  it('INT-2: deadlineFrom adds whole days', () => {
    expect(deadlineFrom(NOW, 7).toISOString()).toBe('2026-12-18T10:00:00.000Z');
  });
  it('INT-2: relativeDeadline reads in days, hours, minutes and passed', () => {
    const at = (ms: number) => new Date(NOW.getTime() + ms);
    expect(relativeDeadline(at(2 * 86400000 + 3600000), NOW)).toBe('in 2 days');
    expect(relativeDeadline(at(86400000), NOW)).toBe('in 1 day');
    expect(relativeDeadline(at(5 * 3600000 + 1000), NOW)).toBe('in 5 h');
    expect(relativeDeadline(at(12 * 60000), NOW)).toBe('in 12 min');
    expect(relativeDeadline(at(1000), NOW)).toBe('in 1 min');
    expect(relativeDeadline(at(0), NOW)).toBe('passed');
    expect(relativeDeadline(at(-5000), NOW)).toBe('passed');
  });
});

describe('VI-4: labels and links', () => {
  it('VI-4: every status has a label and links are role-prefixed', () => {
    expect(VIDEO_STATUS_LABELS['in-progress']).toBe('In progress');
    expect(Object.keys(VIDEO_STATUS_LABELS)).toHaveLength(6);
    expect(videoInterviewsBase('admin')).toBe('/admin/video-interviews');
    expect(videoInterviewsBase('recruiter')).toBe('/recruiter/video-interviews');
    expect(videoInterviewsBase('hiring-manager')).toBe('/hiring/video-interviews');
  });
});

describe('VI-PARTIAL (AC-19): partial interviews', () => {
  const kit = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }, { id: 'q4' }, { id: 'q5' }];
  const answers = ['q1', 'q2', 'q3', 'q5'].map((questionId) => ({ questionId }));

  it('VI-PARTIAL: a submitted interview with a question not answered is labelled "Partial, 4 of 5 answered"', () => {
    expect(partialLabel({ status: 'submitted', kitSnapshot: kit, answers, notAnsweredQuestionIds: ['q4'] })).toBe('Partial, 4 of 5 answered');
  });
  it('VI-PARTIAL: a complete or unsubmitted interview has no partial label', () => {
    const all = kit.map((q) => ({ questionId: q.id }));
    expect(partialLabel({ status: 'submitted', kitSnapshot: kit, answers: all })).toBeNull();
    expect(partialLabel({ status: 'submitted', kitSnapshot: kit, answers: all, notAnsweredQuestionIds: [] })).toBeNull();
    expect(partialLabel({ status: 'in-progress', kitSnapshot: kit, answers, notAnsweredQuestionIds: ['q4'] })).toBeNull();
  });
  it('VI-PARTIAL: an answer beats a not-answered mark for the same question', () => {
    const iv = { status: 'submitted', kitSnapshot: kit, answers: kit.map((q) => ({ questionId: q.id })), notAnsweredQuestionIds: ['q4'] };
    expect(notAnsweredIds(iv).size).toBe(0);
    expect(partialLabel(iv)).toBeNull();
    expect([...notAnsweredIds({ status: 'submitted', kitSnapshot: kit, answers, notAnsweredQuestionIds: ['q4'] })]).toEqual(['q4']);
  });  it('VI5.0: an interview submitted by its deadline reads "Partial: expired before finishing, 3 of 5 answered"', () => {
    const three = ['q1', 'q2', 'q3'].map((questionId) => ({ questionId }));
    expect(partialLabel({ status: 'submitted', kitSnapshot: kit, answers: three, notAnsweredQuestionIds: ['q4', 'q5'], expiredBeforeFinishing: true })).toBe(
      'Partial: expired before finishing, 3 of 5 answered'
    );
  });
});

describe('VI-4 (VER-1): restarts before submitting, for reviewers', () => {
  it('VI-4 (VER-1): the wording is neutral and counted; no label at 0 or for an answer saved before VER-1', () => {
    expect(restartLabel(1)).toBe('Answer re-sent or restarted 1 time before submitting');
    expect(restartLabel(3)).toBe('Answer re-sent or restarted 3 times before submitting');
    expect(restartLabel(0)).toBeNull();
    expect(restartLabel(-1)).toBeNull();
    expect(restartLabel(1.5)).toBeNull();
    expect(answerRestarts({ restarts: 2 })).toBe(2);
    expect(answerRestarts({})).toBe(0);
    expect(answerRestarts(undefined)).toBe(0);
    expect(RESTART_TIP).toBe(
      "The candidate's answer was sent again, or started again before it was saved — for example after a dropped connection or closing the page. This is allowed and doesn't use up a take."
    );
  });
});
