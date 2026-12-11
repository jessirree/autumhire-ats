import { describe, it, expect } from 'vitest';
import {
  OFFER_APPROVAL_REQUIRED,
  canCancelVideoInvite,
  canDeleteVideoKit,
  canInviteToVideo,
  canManageVideoKits,
  canPlayVideo,
  canRecordVideoResult,
  canRemindVideoInvite,
  canScoreVideo,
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

  it('SEC-3 M41: recruiter and admin manage video kits; HM and candidate cannot', () => {
    expect(canManageVideoKits('recruiter')).toBe(true);
    expect(canManageVideoKits('admin')).toBe(true);
    expect(canManageVideoKits('hiring-manager')).toBe(false);
    expect(canManageVideoKits('candidate')).toBe(false);
    expect(canManageVideoKits(undefined)).toBe(false);
  });

  it('SEC-3 M42: only an admin deletes a video kit', () => {
    expect(canDeleteVideoKit('admin')).toBe(true);
    expect(canDeleteVideoKit('recruiter')).toBe(false);
    expect(canDeleteVideoKit('hiring-manager')).toBe(false);
    expect(canDeleteVideoKit('candidate')).toBe(false);
  });

  it('SEC-3 M45: only recruiter and admin invite to video', () => {
    expect(canInviteToVideo('recruiter')).toBe(true);
    expect(canInviteToVideo('admin')).toBe(true);
    expect(canInviteToVideo('hiring-manager')).toBe(false);
    expect(canInviteToVideo('candidate')).toBe(false);
  });

  it('SEC-3 M46: only recruiter and admin cancel a video invite', () => {
    expect(canCancelVideoInvite('recruiter')).toBe(true);
    expect(canCancelVideoInvite('admin')).toBe(true);
    expect(canCancelVideoInvite('hiring-manager')).toBe(false);
    expect(canCancelVideoInvite('candidate')).toBe(false);
  });

  it('SEC-3 M47: only recruiter and admin send video reminders', () => {
    expect(canRemindVideoInvite('recruiter')).toBe(true);
    expect(canRemindVideoInvite('admin')).toBe(true);
    expect(canRemindVideoInvite('hiring-manager')).toBe(false);
    expect(canRemindVideoInvite('candidate')).toBe(false);
  });

  it('SEC-3 M48: scoring a video is recruiter, admin, or an HM in scope', () => {
    const job = { hiringTeamIds: ['hm1'] };
    expect(canScoreVideo('recruiter', 'r', job)).toBe(true);
    expect(canScoreVideo('admin', 'a', job)).toBe(true);
    expect(canScoreVideo('hiring-manager', 'hm1', job)).toBe(true);
    expect(canScoreVideo('hiring-manager', 'hm2', job)).toBe(false);
    expect(canScoreVideo('hiring-manager', undefined, job)).toBe(false);
    expect(canScoreVideo('candidate', 'c', job)).toBe(false);
  });

  it('SEC-3 M49: playing a recording is recruiter, admin, or an HM in scope', () => {
    const job = { hiringTeam: [{ id: 'hm1' }] };
    expect(canPlayVideo('recruiter', 'r', job)).toBe(true);
    expect(canPlayVideo('admin', 'a', job)).toBe(true);
    expect(canPlayVideo('hiring-manager', 'hm1', job)).toBe(true);
    expect(canPlayVideo('hiring-manager', 'hm2', job)).toBe(false);
    expect(canPlayVideo('candidate', 'c', job)).toBe(false);
  });

  it('SEC-3 M51 (VI5.5): Record result on a completed video interview is recruiter, admin, or an HM on its panel; never a live interview', () => {
    const video = { mode: 'async-video', status: 'completed', panelIds: ['r', 'hm1'] };
    expect(canRecordVideoResult('recruiter', 'r2', video)).toBe(true);
    expect(canRecordVideoResult('admin', 'a', video)).toBe(true);
    expect(canRecordVideoResult('hiring-manager', 'hm1', video)).toBe(true);
    expect(canRecordVideoResult('hiring-manager', 'hm2', video)).toBe(false);
    expect(canRecordVideoResult('candidate', 'c', video)).toBe(false);
    expect(canRecordVideoResult('hiring-manager', 'hm1', { ...video, mode: 'video' })).toBe(false);
    expect(canRecordVideoResult('recruiter', 'r', { ...video, mode: 'in-person' })).toBe(false);
    expect(canRecordVideoResult('hiring-manager', 'hm1', { ...video, status: 'cancelled' })).toBe(false);
  });

  it('Q6: offer approval stays optional until the client answers', () => {
    expect(OFFER_APPROVAL_REQUIRED).toBe(false);
  });
});
