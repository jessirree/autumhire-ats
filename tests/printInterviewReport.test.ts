import { describe, it, expect } from 'vitest';
import { buildInterviewReportHtml } from '../src/lib/printInterviewReport';
import type { Interview } from '../src/services/interviewService';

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
