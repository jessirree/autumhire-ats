import { describe, it, expect } from 'vitest';
// CommonJS module from functions/: JA-7, the scheduled job auto-close (I6.5).
import { dateInZone, selectJobsToClose, shouldAutoClose } from '../functions/jobAutoCloseCore.js';

const job = (id: string, status: string, closingDate?: string) => ({ id, status, ...(closingDate !== undefined ? { closingDate } : {}) });

describe('JA-7: which jobs the daily run closes', () => {
  it('JA-7: the closing day itself is still open; the next Nairobi day closes it', () => {
    const jobs = [job('J', 'Active', '2026-12-10')];
    // 23:59:59 on 10 Dec in Nairobi (UTC+3) is 20:59:59 UTC.
    expect(selectJobsToClose(jobs, new Date('2026-12-10T20:59:59Z'))).toEqual([]);
    // Midnight in Nairobi is 21:00 UTC the evening before.
    expect(selectJobsToClose(jobs, new Date('2026-12-10T21:00:00Z'))).toEqual(['J']);
    // The scheduled run itself, 00:15 on 11 Dec Nairobi.
    expect(selectJobsToClose(jobs, new Date('2026-12-10T21:15:00Z'))).toEqual(['J']);
  });

  it('JA-7: the date is Nairobi\'s, not UTC\'s or the server\'s', () => {
    const at = new Date('2026-12-10T22:30:00Z'); // still 10 Dec in UTC, already 11 Dec in Nairobi
    expect(dateInZone(at)).toBe('2026-12-11');
    expect(dateInZone(at, 'UTC')).toBe('2026-12-10');
    expect(selectJobsToClose([job('J', 'Active', '2026-12-10')], at)).toEqual(['J']);
    expect(selectJobsToClose([job('J', 'Active', '2026-12-10')], at, 'UTC')).toEqual([]);
  });

  it('JA-7: a re-opened job stays open until its new date is over', () => {
    const reopened = job('R', 'Re-advertised', '2026-12-20');
    expect(selectJobsToClose([reopened], new Date('2026-12-15T06:00:00Z'))).toEqual([]);
    expect(selectJobsToClose([reopened], new Date('2026-12-20T20:00:00Z'))).toEqual([]);
    expect(selectJobsToClose([reopened], new Date('2026-12-20T21:15:00Z'))).toEqual(['R']);
  });

  it('JA-7: a job re-opened with no closing date is never auto-closed', () => {
    expect(shouldAutoClose(job('N', 'Re-advertised'), '2099-01-01')).toBe(false);
    expect(shouldAutoClose(job('N', 'Active', ''), '2099-01-01')).toBe(false);
  });

  it('JA-7: only Active and Re-advertised jobs are closed; drafts, closed, cancelled and pending are left', () => {
    const today = '2027-01-01';
    const jobs = ['Active', 'Re-advertised', 'Draft', 'Pending', 'Closed', 'Cancelled'].map((s) => job(s, s, '2026-12-01'));
    expect(jobs.filter((j) => shouldAutoClose(j, today)).map((j) => j.id)).toEqual(['Active', 'Re-advertised']);
  });

  it('JA-7: a malformed closing date is treated as no deadline, not as expired', () => {
    expect(shouldAutoClose(job('M', 'Active', '10/12/2026'), '2027-01-01')).toBe(false);
    expect(shouldAutoClose({ id: 'T', status: 'Active', closingDate: 20261210 }, '2027-01-01')).toBe(false);
    expect(shouldAutoClose(null, '2027-01-01')).toBe(false);
  });
});
