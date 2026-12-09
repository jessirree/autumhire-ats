import { describe, expect, it } from 'vitest';
import { shouldSendJobAlert, type JobAlertCheck } from '../src/lib/jobAlertEligibility';

const PUBLIC_NEW: JobAlertCheck = { newStatus: 'Active', isConfidential: false, showOnCareerSite: true, advertType: 'external' };

describe('shouldSendJobAlert (C3, audit I4 #3/#4)', () => {
  it('a new public job is announced', () => {
    expect(shouldSendJobAlert(PUBLIC_NEW)).toBe(true);
  });
  it('a draft published for the first time is announced', () => {
    expect(shouldSendJobAlert({ ...PUBLIC_NEW, previousStatus: 'Draft' })).toBe(true);
  });
  it('a confidential job is never announced', () => {
    expect(shouldSendJobAlert(PUBLIC_NEW)).toBe(true); // control
    expect(shouldSendJobAlert({ ...PUBLIC_NEW, isConfidential: true })).toBe(false);
  });
  it('an internal or off-career-site job is never announced', () => {
    expect(shouldSendJobAlert({ ...PUBLIC_NEW, advertType: 'internal' })).toBe(false);
    expect(shouldSendJobAlert({ ...PUBLIC_NEW, showOnCareerSite: false })).toBe(false);
  });
  it('re-saving a job that is already live is not a new job', () => {
    expect(shouldSendJobAlert({ ...PUBLIC_NEW, previousStatus: 'Active' })).toBe(false);
    expect(shouldSendJobAlert({ ...PUBLIC_NEW, previousStatus: 'Re-advertised', newStatus: 'Re-advertised' })).toBe(false);
  });
  it('a saved draft is not announced', () => {
    expect(shouldSendJobAlert({ ...PUBLIC_NEW, newStatus: 'Draft' })).toBe(false);
  });
});
