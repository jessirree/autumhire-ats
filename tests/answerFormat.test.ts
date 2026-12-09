import { describe, it, expect } from 'vitest';
import { dateAnswerToUtcDate, formatAnswerForDisplay, formatDateAnswer } from '../src/lib/answerFormat';

describe('dateAnswerToUtcDate (C4)', () => {
  it('reads YYYY-MM-DD as that calendar date at 00:00 UTC', () => {
    const d = dateAnswerToUtcDate('2026-12-09')!;
    expect(d.toISOString()).toBe('2026-12-09T00:00:00.000Z');
    expect(dateAnswerToUtcDate(' 2024-02-29 ')!.toISOString()).toBe('2024-02-29T00:00:00.000Z');
  });

  it('rejects text that is not a real date instead of rolling it over', () => {
    expect(dateAnswerToUtcDate('2026-02-30')).toBeNull();
    expect(dateAnswerToUtcDate('2025-02-29')).toBeNull();
    expect(dateAnswerToUtcDate('2026-13-01')).toBeNull();
    expect(dateAnswerToUtcDate('09/12/2026')).toBeNull();
    expect(dateAnswerToUtcDate('')).toBeNull();
    expect(dateAnswerToUtcDate(undefined)).toBeNull();
  });
});

describe('formatDateAnswer', () => {
  it('formats as day, short month, year (unambiguous across locales)', () => {
    expect(formatDateAnswer('2026-12-09')).toBe('9 Dec 2026');
    expect(formatDateAnswer('2027-01-31')).toBe('31 Jan 2027');
  });

  it('does not shift the day for a viewer in UTC+3 or UTC-8', () => {
    // The formatter pins timeZone: 'UTC', so the process TZ cannot move it.
    const original = process.env.TZ;
    for (const tz of ['Africa/Nairobi', 'America/Los_Angeles']) {
      process.env.TZ = tz;
      expect(formatDateAnswer('2026-01-01')).toBe('1 Jan 2026');
    }
    process.env.TZ = original;
  });

  it('returns anything unparseable unchanged', () => {
    expect(formatDateAnswer('next week')).toBe('next week');
    expect(formatDateAnswer('')).toBe('');
    expect(formatDateAnswer(null)).toBe('');
  });
});

describe('formatAnswerForDisplay', () => {
  it('formats only date-type answers', () => {
    expect(formatAnswerForDisplay('date', '2026-12-09')).toBe('9 Dec 2026');
    expect(formatAnswerForDisplay('text', '2026-12-09')).toBe('2026-12-09');
    expect(formatAnswerForDisplay(undefined, 'yes')).toBe('yes');
  });
});
