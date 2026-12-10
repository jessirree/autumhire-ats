import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import {
  INTERVIEW_MODE_LABELS,
  formatInterviewWhen,
  hiredCountByJob,
  interviewSlots,
  isJobFilled,
  isSchedulableApplication,
  schedulableJobs,
  vacanciesFor,
} from '../src/lib/interviewScheduling';
import type { JobStatus } from '../src/services/jobService';

describe('isSchedulableApplication (C15, C19b)', () => {
  it('offers shortlisted candidates and those already at interview', () => {
    expect(isSchedulableApplication({ status: 'shortlisted' })).toBe(true);
    expect(isSchedulableApplication({ status: 'interview' })).toBe(true);
  });
  it('does not offer any other status, or an archived file', () => {
    for (const status of ['applied', 'longlisted', 'offer', 'hired', 'regretted', 'rejected', 'withdrawn'] as const) {
      expect(isSchedulableApplication({ status })).toBe(false);
    }
    expect(isSchedulableApplication({ status: 'shortlisted', archived: true })).toBe(false);
  });
});

describe('filled jobs (C16)', () => {
  it('counts hires per job', () => {
    const counts = hiredCountByJob([
      { jobId: 'A', status: 'hired' },
      { jobId: 'A', status: 'hired' },
      { jobId: 'A', status: 'shortlisted' },
      { jobId: 'B', status: 'offer' },
    ]);
    expect(counts.get('A')).toBe(2);
    expect(counts.get('B')).toBeUndefined();
  });

  it('reads the number of positions from the requisition, defaulting to one', () => {
    const vac = new Map([['REQ-1', 3], ['REQ-0', 0]]);
    expect(vacanciesFor({ requisitionId: 'REQ-1' }, vac)).toBe(3);
    expect(vacanciesFor({ requisitionId: 'REQ-MISSING' }, vac)).toBe(1);
    expect(vacanciesFor({ requisitionId: 'REQ-0' }, vac)).toBe(1);
    expect(vacanciesFor({}, vac)).toBe(1);
  });

  it('a job is filled once hires reach its positions', () => {
    expect(isJobFilled(0, 1)).toBe(false);
    expect(isJobFilled(1, 1)).toBe(true);
    expect(isJobFilled(2, 3)).toBe(false);
    expect(isJobFilled(3, 3)).toBe(true);
  });

  it('offers Active, Re-advertised and Closed jobs; never Draft, Pending, Cancelled or filled ones', () => {
    const job = (id: string, status: JobStatus, requisitionId?: string) => ({ id, status, requisitionId });
    const jobs = [
      job('active', 'Active'),
      job('readvertised', 'Re-advertised'),
      job('closed', 'Closed'),
      job('draft', 'Draft'),
      job('pending', 'Pending'),
      job('cancelled', 'Cancelled'),
      job('filled', 'Active'),
      job('two-posts-one-hire', 'Active', 'REQ-2'),
    ];
    const hired = new Map([['filled', 1], ['two-posts-one-hire', 1]]);
    const offered = schedulableJobs(jobs, hired, new Map([['REQ-2', 2]])).map((j) => j.id);
    expect(offered).toEqual(['active', 'readvertised', 'closed', 'two-posts-one-hire']);
  });
});

describe('interviewSlots (C20)', () => {
  it('gives everyone the same start when not staggered', () => {
    expect(interviewSlots('2027-06-15T10:00', 3, 45, false)).toEqual([
      '2027-06-15T10:00',
      '2027-06-15T10:00',
      '2027-06-15T10:00',
    ]);
  });

  it('staggers by the duration, across the hour and midnight', () => {
    expect(interviewSlots('2027-06-15T10:00', 3, 45, true)).toEqual([
      '2027-06-15T10:00',
      '2027-06-15T10:45',
      '2027-06-15T11:30',
    ]);
    expect(interviewSlots('2027-06-15T23:30', 2, 60, true)).toEqual(['2027-06-15T23:30', '2027-06-16T00:30']);
  });

  it('rejects a value that is not datetime-local', () => {
    expect(() => interviewSlots('15/06/2027 10:00', 1, 60, false)).toThrow();
  });
});

describe('formatInterviewWhen (I2.4)', () => {
  it('writes the wall-clock date and time that was scheduled', () => {
    expect(formatInterviewWhen('2027-06-15T10:00')).toBe('Tuesday 15 June 2027 at 10:00');
  });
  it('falls back to the raw value instead of "Invalid Date"', () => {
    expect(formatInterviewWhen('not a date')).toBe('not a date');
  });
});

describe("D4: the 'async-video' interview mode (video interviews Wave 0)", () => {
  it('is labelled "Video interview (recorded)", next to the three scheduled modes', () => {
    expect(INTERVIEW_MODE_LABELS).toEqual({
      'in-person': 'In person',
      video: 'Video call',
      phone: 'Phone call',
      'async-video': 'Video interview (recorded)',
    });
  });
  it("is not offered by the scheduler's mode picker: only the video flow creates one", () => {
    const page = readFileSync('src/pages/recruiter/InterviewsPage.tsx', 'utf8');
    const picker = /<select[^>]*id="schedule-mode"[\s\S]*?<\/select>/.exec(page)?.[0] ?? '';
    const offered = [...picker.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
    // Positive control: the picker was found and lists the scheduled modes.
    expect(offered).toEqual(['video', 'in-person', 'phone']);
    expect(offered).not.toContain('async-video');
  });
});
