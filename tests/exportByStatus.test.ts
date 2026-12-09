import { describe, it, expect } from 'vitest';
import {
  exportFileName,
  filterByStatuses,
  isAllStatuses,
  nothingToExport,
  statusFileSuffix,
  statusSelectionLabel,
} from '../src/lib/exportByStatus';
import type { ApplicationStatus } from '../src/services/applicationService';

// C14: export candidates by status.
const apps = [
  { id: 'a', status: 'applied' as ApplicationStatus },
  { id: 'l', status: 'longlisted' as ApplicationStatus },
  { id: 's1', status: 'shortlisted' as ApplicationStatus },
  { id: 's2', status: 'shortlisted' as ApplicationStatus },
  { id: 'r', status: 'rejected' as ApplicationStatus },
];
const ALL: ApplicationStatus[] = ['applied', 'longlisted', 'shortlisted', 'interview', 'offer', 'hired', 'regretted', 'rejected', 'withdrawn'];
const DAY = new Date('2026-12-10T09:30:00Z');

describe('filterByStatuses (C14)', () => {
  it('keeps every row when no status is chosen (default all)', () => {
    expect(filterByStatuses(apps, []).map((a) => a.id)).toEqual(['a', 'l', 's1', 's2', 'r']);
  });

  it('keeps every row when every status is ticked', () => {
    expect(isAllStatuses(ALL)).toBe(true);
    expect(filterByStatuses(apps, ALL)).toHaveLength(5);
  });

  it('keeps only the chosen statuses', () => {
    expect(filterByStatuses(apps, ['shortlisted']).map((a) => a.id)).toEqual(['s1', 's2']);
    expect(filterByStatuses(apps, ['longlisted', 'rejected']).map((a) => a.id)).toEqual(['l', 'r']);
  });

  it('filters on the stored value: "applied" is what New is stored as', () => {
    expect(filterByStatuses(apps, ['applied']).map((a) => a.id)).toEqual(['a']);
  });

  it('returns nothing for a chosen status no row has', () => {
    expect(filterByStatuses(apps, ['hired'])).toEqual([]);
  });
});

describe('export file name (C14)', () => {
  it('names a single status', () => {
    expect(exportFileName('JOB-12-applications', ['shortlisted'], 'xlsx', DAY)).toBe('JOB-12-applications-shortlisted-2026-12-10.xlsx');
  });

  it('says "all" when unfiltered, either way', () => {
    expect(exportFileName('applications', [], 'csv', DAY)).toBe('applications-all-2026-12-10.csv');
    expect(statusFileSuffix(ALL)).toBe('all');
  });

  it('lists several statuses in pipeline order, whatever order they were ticked', () => {
    expect(statusFileSuffix(['shortlisted', 'longlisted'])).toBe('longlisted-shortlisted');
  });

  it('uses the label a person reads (New), not the stored value', () => {
    expect(statusFileSuffix(['applied'])).toBe('new');
  });

  it('labels the picker button', () => {
    expect(statusSelectionLabel([])).toBe('All statuses');
    expect(statusSelectionLabel(['applied'])).toBe('New');
    expect(statusSelectionLabel(['longlisted', 'shortlisted'])).toBe('2 statuses');
  });
});

describe('nothingToExport (audit I4 #8)', () => {
  it('names the chosen statuses and where they were looked for', () => {
    expect(nothingToExport(['shortlisted'])).toBe('No Shortlisted applications on this job; nothing was exported.');
    expect(nothingToExport([], true)).toBe('No applications match the filters on this page; nothing was exported.');
  });
});
