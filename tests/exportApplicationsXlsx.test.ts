import { describe, it, expect } from 'vitest';
import writeXlsxFile from 'write-excel-file/node';
import { panelCommentSheetRows } from '../src/lib/exportApplicationsXlsx';
import type { Interview, PanelScore } from '../src/services/interviewService';

// Audit I3 #8: one malformed legacy score must not stop the job's export.
describe('panelCommentSheetRows (C13)', () => {
  const interview = (scores: unknown[]) =>
    ({ candidateName: 'Asha Wanjiru', scheduledAt: '2027-05-01T10:00', panelIds: ['a'], scores: scores as PanelScore[] }) as Interview;

  it('writes a valid sheet when a legacy score is a string, missing or NaN, leaving those cells empty', async () => {
    const rows = panelCommentSheetRows([
      interview([
        { panelistId: 'a', panelistName: 'Panel A', score: 80, comments: 'Strong' },
        { panelistId: 'b', panelistName: 'Panel B', score: '85', comments: 'typed by hand' },
        { panelistId: 'c', score: Number.NaN },
        { panelistId: 'd', panelistName: 'Panel D' },
      ]),
    ]);
    expect(rows).toHaveLength(5); // header + every score, bad ones included
    expect(rows[1][4]).toMatchObject({ value: 80, type: Number }); // positive control
    expect(rows.slice(2).map((r) => r[4])).toEqual([null, null, null]);
    expect(rows[2][5]).toMatchObject({ value: 'typed by hand' });

    const buffer = await writeXlsxFile([{ data: rows, sheet: 'Panel comments' }]).toBuffer();
    expect(buffer.length).toBeGreaterThan(0);
  });
});
