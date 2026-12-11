/**
 * SEC-3 (Wave I, batch I5 stage B): what each staff role may do, in the
 * client, mirroring firestore.rules cell by cell (docs/sec-3-permission-matrix.md §3).
 * The rules are the real access control; these helpers only hide or disable
 * what a role may not do, so nobody meets a raw permission error.
 * Pure functions, unit-tested in tests/permissions.test.ts.
 */
import type { ApplicationStatus } from '../services/applicationService';

/**
 * SEC-3 Q6 (matrix §8.2): must every offer be approved by an HM or admin?
 * The client has not answered yet. While false, OffersPage offers "No
 * approval needed". To make approval mandatory, set this to true AND make
 * offerApprovalRequired() in firestore.rules return true.
 */
export const OFFER_APPROVAL_REQUIRED: boolean = false;

type Role = string | undefined;

export function isRecruiterOrAdmin(role: Role): boolean {
  return role === 'admin' || role === 'recruiter';
}

/** A job's scope list, tolerant of jobs saved before hiringTeamIds existed. */
export function hiringTeamIdsOf(job: {
  hiringTeamIds?: string[];
  hiringTeam?: { id: string }[];
}): string[] {
  if (Array.isArray(job.hiringTeamIds)) return job.hiringTeamIds;
  // Pre-backfill fallback for the list only: the rules read hiringTeamIds,
  // so until scripts/backfill-hiring-team-ids.cjs has run, such a job's
  // candidates load only under the old rules (frontend deploys first).
  return (job.hiringTeam ?? []).map((m) => m.id);
}

/**
 * The job's hiring team ids as saved: the team's members plus the
 * requisition's hiring manager, who is always on it (SEC-3 Q1).
 */
export function computeHiringTeamIds(
  team: { id: string }[],
  requisitionHiringManagerId?: string | null
): string[] {
  const ids = team.map((m) => m.id).filter(Boolean);
  if (requisitionHiringManagerId) ids.push(requisitionHiringManagerId);
  return [...new Set(ids)];
}

/** May this user see (and act on) the job's candidates? Recruiters and admins: every job. */
export function canSeeJobCandidates(
  role: Role,
  uid: string | undefined,
  job: { hiringTeamIds?: string[]; hiringTeam?: { id: string }[] }
): boolean {
  if (isRecruiterOrAdmin(role)) return true;
  if (role === 'hiring-manager' && uid) return hiringTeamIdsOf(job).includes(uid);
  return false;
}

/** M14: the statuses this role may move an application to from `from`. */
export function statusMovesFor(role: Role, from: ApplicationStatus): ApplicationStatus[] {
  if (isRecruiterOrAdmin(role)) {
    return ['longlisted', 'shortlisted', 'interview', 'offer', 'rejected'];
  }
  if (role === 'hiring-manager') {
    if (from === 'longlisted') return ['shortlisted', 'rejected'];
    if (from === 'shortlisted') return ['rejected'];
  }
  return [];
}

/** M16: re-scoring answers (JA-11, the recruiter's long-listing step). */
export const canRescoreAnswers = isRecruiterOrAdmin;
/** M33: reference checks (REF-1, the resourcing team). */
export const canManageReferenceChecks = isRecruiterOrAdmin;
/** M20: scheduling interviews. */
export const canScheduleInterviews = isRecruiterOrAdmin;
/** M21: adding and removing panel members (never yourself; that is checked separately). */
export const canEditPanel = isRecruiterOrAdmin;
/** M23: cancelling an interview. */
export const canCancelInterview = isRecruiterOrAdmin;

/** M22: recruiters and admins complete any interview; an HM only one whose panel they are on. */
export function canCompleteInterview(
  role: Role,
  uid: string | undefined,
  interview: { panelIds?: string[] }
): boolean {
  if (isRecruiterOrAdmin(role)) return true;
  return role === 'hiring-manager' && !!uid && (interview.panelIds ?? []).includes(uid);
}

// ── Video interviews (M41-M49) ───────────────────────────────────────

/** M41: create, edit, archive and restore video kits. */
export const canManageVideoKits = isRecruiterOrAdmin;
/** M42: deleting a kit is admin only. */
export function canDeleteVideoKit(role: Role): boolean {
  return role === 'admin';
}
/** M45: sending video interview invites. */
export const canInviteToVideo = isRecruiterOrAdmin;
/** M46: cancelling an invite. */
export const canCancelVideoInvite = isRecruiterOrAdmin;
/** M47: sending reminders. */
export const canRemindVideoInvite = isRecruiterOrAdmin;

/** M48: scoring a video interview; an HM only for a job they are on. */
export function canScoreVideo(
  role: Role,
  uid: string | undefined,
  job: { hiringTeamIds?: string[]; hiringTeam?: { id: string }[] }
): boolean {
  return canSeeJobCandidates(role, uid, job);
}

/**
 * M51 (VI5.5, Maina 2026-12-10): "Record result" (result and notes in
 * staff/details) on a completed recorded video interview. Recruiters and
 * admins; a hiring manager only when on that interview's panel. Live
 * interviews never: their result is set by completing them (M22).
 */
export function canRecordVideoResult(
  role: Role,
  uid: string | undefined,
  interview: { mode?: string; status?: string; panelIds?: string[] }
): boolean {
  if (interview.mode !== 'async-video' || interview.status !== 'completed') return false;
  if (isRecruiterOrAdmin(role)) return true;
  return role === 'hiring-manager' && !!uid && (interview.panelIds ?? []).includes(uid);
}

/** M49: playing a recording; an HM only for a job they are on. */
export function canPlayVideo(
  role: Role,
  uid: string | undefined,
  job: { hiringTeamIds?: string[]; hiringTeam?: { id: string }[] }
): boolean {
  return canSeeJobCandidates(role, uid, job);
}
