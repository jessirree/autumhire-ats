import { describe, it, expect } from 'vitest';
import { buildInterviewReportHtml } from '../src/lib/printInterviewReport';
import type { Interview } from '../src/services/interviewService';
import { buildVideoReportData } from '../src/lib/videoInterviewReport';
import type { VideoInterview, VideoInterviewReview } from '../src/services/videoInterviewService';

const base: Interview = {
  id: 'IV-1',
  applicationId: 'APP-1',
  jobId: 'JOB-1',
  jobTitle: 'Research Data Analyst',
  candidateId: 'cand',
  candidateName: 'Asha Wanjiru',
  candidateEmail: 'asha@example.com',
  scheduledAt: '2027-05-01T10:00',
  durationMinutes: 45,
  mode: 'video',
  panel: [{ id: 'p1', name: 'Panel One' }],
  panelIds: ['p1'],
  questions: ['Walk us through a survey you cleaned'],
  scores: [],
  status: 'completed',
  result: 'recommended',
  notes: 'Strong on R',
  candidateResponse: 'confirmed',
};

/** Text of the report's per-panelist score table, tags stripped. */
function scoreTableText(html: string): string {
  const table = /<table class="scores">([\s\S]*?)<\/table>/.exec(html)?.[1] ?? '';
  return table.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

describe('buildInterviewReportHtml (INT-4, C11, C12, C13)', () => {
  it('lists each panelist with score, comment and date, marks former members, and averages over all of them', () => {
    const html = buildInterviewReportHtml({
      ...base,
      scores: [
        { panelistId: 'gone', panelistName: 'Panel Two', score: 80, comments: 'Written before leaving', recordedAt: new Date('2027-05-01T12:00:00Z') },
        { panelistId: 'p1', panelistName: 'Panel One', score: 60, comments: 'Clear thinker', recordedAt: new Date('2027-05-01T11:00:00Z') },
      ],
    });
    const table = scoreTableText(html);
    // Current member first, then the former one, flagged.
    expect(table).toMatch(/Panel One 60 \/100 Clear thinker .+ Panel Two \(former panel member\) 80 \/100 Written before leaving/);
    expect(table).toContain(new Date('2027-05-01T11:00:00Z').toLocaleDateString());
    expect(html).toContain('<div class="num">70</div>');
    expect(html).toContain('Avg. of 2 panelists');
  });

  it('says "Not scored" rather than 0 or NaN when nobody scored', () => {
    const html = buildInterviewReportHtml(base);
    expect(html).toContain('<div class="num">Not scored</div>');
    expect(html).not.toContain('NaN');
    expect(html).toContain('No panel scores were recorded for this interview.');
    expect(html).toContain('Awaiting scores from: Panel One');
  });

  it('escapes panel comments', () => {
    const html = buildInterviewReportHtml({
      ...base,
      scores: [{ panelistId: 'p1', panelistName: 'Panel One', score: 50, comments: '<img src=x onerror=alert(1)>' }],
    });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

// VI5.6 (06 E10): a recorded video interview's report.

describe('INT-4 / VI5.6: the report of a recorded video interview', () => {
  const kit = [
    { id: 'q2', order: 2, text: 'How do you check data quality?', guidance: '', thinkSeconds: 30, maxSeconds: 60, attemptsAllowed: 1 },
    { id: 'q1', order: 1, text: 'Describe a <survey> you planned.', guidance: '', thinkSeconds: 30, maxSeconds: 60, attemptsAllowed: 1 },
    { id: 'q3', order: 3, text: 'Why this role?', guidance: '', thinkSeconds: 30, maxSeconds: 60, attemptsAllowed: 1 },
  ];
  const iv = {
    id: 'VI-1', status: 'submitted', kitSnapshot: kit,
    answers: [{ questionId: 'q1' }, { questionId: 'q2' }], notAnsweredQuestionIds: ['q3'],
  } as unknown as VideoInterview;
  const entry = (panelistName: string, submitted: boolean, over: Record<string, unknown> = {}) => ({
    panelistId: panelistName, panelistName, submitted, recordedAt: null,
    perQuestion: [{ questionId: 'q1', score: 4, comments: 'Clear plan' }, { questionId: 'q2', score: 3, comments: '' }],
    overall: 63, recommendation: 'recommended', recommendationChosen: true, comments: 'Solid', ...over,
  });
  const review = {
    rubrics: {},
    scores: [entry('Rita Recruiter', true), entry('Pat Panel', true, { overall: 25, recommendation: 'not-recommended', comments: '' }), entry('Drafty', false, { recommendation: 'on-hold', recommendationChosen: false })],
  } as unknown as VideoInterviewReview;
  const video = buildVideoReportData(iv, review);
  const html = buildInterviewReportHtml({ ...base, mode: 'async-video', videoInterviewId: 'VI-1', questions: kit.map((q) => q.text) }, video);
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  it('INT-4 / VI5.6: the Mode row reads "Video interview (recorded)", never the raw async-video', () => {
    expect(text).toContain('Mode Video interview (recorded)');
    expect(text).not.toContain('async-video');
  });
  it('INT-4 / VI5.6: per question in kit order, each submitted reviewer\'s 1-5 score and comments; the partial label; the unanswered question marked', () => {
    expect(text).toContain('Video Interview Scorecards');
    expect(text).toContain('Partial, 2 of 3 answered');
    expect(text).toMatch(/Q1\. Describe a &lt;survey&gt; you planned\. Reviewer Score Comments Rita Recruiter 4 \/5 Clear plan Pat Panel 4 \/5 Clear plan/);
    expect(text).toMatch(/Q2\. How do you check data quality\? Reviewer Score Comments Rita Recruiter 3 \/5 No comments/);
    expect(text).toMatch(/Q3\. Why this role\? Not answered/);
    expect(html).not.toContain('<survey>');
  });
  it('INT-4 / VI5.6: the overall score, recommendation and comments per reviewer; a draft is counted, never shown', () => {
    expect(text).toMatch(/Overall Reviewer Overall Recommendation Comments Rita Recruiter 63 \/100 Recommended Solid Pat Panel 25 \/100 Not recommended No comments/);
    expect(text).toContain('1 draft scorecard not included.');
    expect(text).not.toContain('Drafty');
  });
  it('INT-4 / VI5.6: the scorecards replace the plain question list; without video data the old report is unchanged', () => {
    expect(text).not.toContain('Interview Questions');
    const plain = buildInterviewReportHtml(base);
    expect(plain).toContain('Interview Questions'); // positive control for the line above
    expect(plain).not.toContain('Video Interview Scorecards');
    expect(plain.replace(/<[^>]+>/g, ' ')).toContain('Video call');
  });
  it('INT-4 (VER-1): a question restarted before submitting says so on its line; no line at 0 or for an answer saved before VER-1', () => {
    const restarted = { ...iv, answers: [{ questionId: 'q1' }, { questionId: 'q2', restarts: 2 }] } as unknown as VideoInterview;
    const t = buildInterviewReportHtml({ ...base, mode: 'async-video' }, buildVideoReportData(restarted, review)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(t).toMatch(/Q2\. How do you check data quality\? Answer re-sent or restarted 2 times before submitting Reviewer Score/);
    expect(t).toMatch(/Q1\. Describe a &lt;survey&gt; you planned\. Reviewer Score/); // control: q1 has no restarts field
    expect(t.match(/re-sent or restarted/g)).toHaveLength(1);
    expect(text).not.toContain('re-sent or restarted'); // the fixture without restarts
  });
  it('INT-4 / VI5.6: expired before finishing, and no scorecard yet', () => {
    const expired = buildVideoReportData({ ...iv, expiredBeforeFinishing: true } as VideoInterview, null);
    expect(expired.partial).toBe('Partial: expired before finishing, 2 of 3 answered');
    expect(expired.scorecards).toEqual([]);
    const h = buildInterviewReportHtml({ ...base, mode: 'async-video' }, expired).replace(/<[^>]+>/g, ' ');
    expect(h).toContain('No scorecards have been submitted for this video interview.');
    expect(h).toContain('Not scored yet.');
  });
});
