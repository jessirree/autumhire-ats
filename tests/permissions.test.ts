import { describe, it, expect } from 'vitest';
import {
  OFFER_APPROVAL_REQUIRED,
  canCancelInterview,
  canCompleteInterview,
  canEditPanel,
  canManageReferenceChecks,
  canRescoreAnswers,
  canScheduleInterviews,
  canSeeJobCandidates,
  computeHiringTeamIds,
  hiringTeamIdsOf,
  statusMovesFor,
} from '../src/lib/permissions';

// SEC-3 (I5): the client mirror of firestore.rules. These pin the UI to the
// matrix so a hidden button and the rule that refuses it cannot drift apart.
describe('SEC-3 permissions (client mirror of the matrix)', () => {
  it('Q1: computeHiringTeamIds is the team plus the requisition HM, once each', () => {
    expect(computeHiringTeamIds([{ id: 'a' }, { id: 'b' }], 'hm')).toEqual(['a', 'b', 'hm']);
    expect(computeHiringTeamIds([{ id: 'hm' }, { id: 'a' }], 'hm')).toEqual(['hm', 'a']);
    expect(computeHiringTeamIds([], null)).toEqual([]);
    expect(computeHiringTeamIds([{ id: '' }, { id: 'a' }], undefined)).toEqual(['a']);
  });

  it('Q1: hiringTeamIdsOf prefers hiringTeamIds and falls back to the team before the backfill', () => {
    expect(hiringTeamIdsOf({ hiringTeamIds: ['x'], hiringTeam: [{ id: 'y' }] })).toEqual(['x']);
    expect(hiringTeamIdsOf({ hiringTeamIds: [], hiringTeam: [{ id: 'y' }] })).toEqual([]);
    expect(hiringTeamIdsOf({ hiringTeam: [{ id: 'y' }] })).toEqual(['y']);
    expect(hiringTeamIdsOf({})).toEqual([]);
  });

  it('Q7: an HM sees a job\'s candidates only when on its team; recruiters and admins always', () => {
    const job = { hiringTeamIds: ['hm1'] };
    expect(canSeeJobCandidates('hiring-manager', 'hm1', job)).toBe(true);
    expect(canSeeJobCandidates('hiring-manager', 'hm2', job)).toBe(false);
    expect(canSeeJobCandidates('recruiter', 'r', job)).toBe(true);
    expect(canSeeJobCandidates('admin', 'a', job)).toBe(true);
    expect(canSeeJobCandidates('candidate', 'hm1', job)).toBe(false);
  });

  it('M14: HM moves are longlisted -> shortlisted/rejected and shortlisted -> rejected', () => {
    expect(statusMovesFor('hiring-manager', 'longlisted')).toEqual(['shortlisted', 'rejected']);
    expect(statusMovesFor('hiring-manager', 'shortlisted')).toEqual(['rejected']);
    for (const s of ['applied', 'interview', 'offer', 'hired', 'rejected', 'regretted', 'withdrawn'] as const) {
      expect(statusMovesFor('hiring-manager', s)).toEqual([]);
    }
    expect(statusMovesFor('recruiter', 'applied')).toEqual(['longlisted', 'shortlisted', 'interview', 'offer', 'rejected']);
    expect(statusMovesFor('admin', 'rejected')).toHaveLength(5);
    expect(statusMovesFor(undefined, 'longlisted')).toEqual([]);
  });

  it('M16, M20, M21, M23, M33: recruiter and admin only', () => {
    for (const can of [canRescoreAnswers, canScheduleInterviews, canEditPanel, canCancelInterview, canManageReferenceChecks]) {
      expect(can('recruiter')).toBe(true);
      expect(can('admin')).toBe(true);
      expect(can('hiring-manager')).toBe(false);
      expect(can('candidate')).toBe(false);
    }
  });

  it('M22: an HM completes only an interview whose panel they are on', () => {
    expect(canCompleteInterview('hiring-manager', 'hm1', { panelIds: ['hm1'] })).toBe(true);
    expect(canCompleteInterview('hiring-manager', 'hm2', { panelIds: ['hm1'] })).toBe(false);
    expect(canCompleteInterview('hiring-manager', 'hm1', {})).toBe(false);
    expect(canCompleteInterview('recruiter', 'r', { panelIds: [] })).toBe(true);
  });

  it('Q6: offer approval stays optional until the client answers', () => {
    expect(OFFER_APPROVAL_REQUIRED).toBe(false);
  });
});
