import type { ApplicationStatus } from '../services/applicationService';
import { APPLICATION_STATUS_LABELS } from './statusLabel';

/**
 * C8b: the one table of bulk status moves, used by the service (which
 * enforces it on freshly read applications) and by the bulk bar (which
 * greys out actions nobody selected can take and words the confirmation).
 * No Firebase here, so tests/bulkTransitions.test.ts runs it directly.
 *
 * Forward moves go only from an earlier open stage; the three "Return to"
 * moves are the only way back. A candidate at Offer, Hired, Rejected,
 * Regretted or Withdrawn is never moved by a bulk action, in either
 * direction. Candidates who can't make a move are skipped, with a reason,
 * never failed.
 */
export type BulkActionKey =
  | 'move-longlist'
  | 'move-shortlist'
  | 'move-interview'
  | 'reject'
  | 'return-new'
  | 'return-longlist'
  | 'return-shortlist';

export interface BulkAction {
  key: BulkActionKey;
  label: string;
  to: ApplicationStatus;
  /** The statuses a candidate may be moved from. */
  from: ApplicationStatus[];
  /** "Return to ...": a move back, recorded as "Returned to <stage>", no notice. */
  back?: { stage: string };
  /** Skip a candidate with a scheduled interview (Return to Shortlist). */
  skipIfScheduledInterview?: boolean;
  /** Move one by one with the candidate's status notice (an HM rejection). */
  notifyEach?: boolean;
}

/** Never moved by a bulk action, forward or back. */
export const BULK_LOCKED_STATUSES: ApplicationStatus[] = ['offer', 'hired', 'rejected', 'regretted', 'withdrawn'];

export const BULK_ACTIONS: Record<BulkActionKey, BulkAction> = {
  'move-longlist': { key: 'move-longlist', label: 'Move to Longlist', to: 'longlisted', from: ['applied'] },
  'move-shortlist': { key: 'move-shortlist', label: 'Move to Shortlist', to: 'shortlisted', from: ['applied', 'longlisted'] },
  'move-interview': { key: 'move-interview', label: 'Move to Interview', to: 'interview', from: ['applied', 'longlisted', 'shortlisted'] },
  reject: { key: 'reject', label: 'Reject Candidates', to: 'rejected', from: ['applied', 'longlisted', 'shortlisted', 'interview'] },
  'return-new': { key: 'return-new', label: 'Return to New', to: 'applied', from: ['longlisted', 'shortlisted'], back: { stage: 'New' } },
  'return-longlist': { key: 'return-longlist', label: 'Return to Longlist', to: 'longlisted', from: ['shortlisted'], back: { stage: 'Longlist' } },
  'return-shortlist': {
    key: 'return-shortlist',
    label: 'Return to Shortlist',
    to: 'shortlisted',
    from: ['interview'],
    back: { stage: 'Shortlist' },
    skipIfScheduledInterview: true,
  },
};

const STAFF_FULL_SET: BulkActionKey[] = [
  'move-longlist',
  'move-shortlist',
  'move-interview',
  'reject',
  'return-new',
  'return-longlist',
  'return-shortlist',
];

/**
 * The bulk actions a role has. Admins and recruiters: the full table.
 * Hiring managers: what their Shortlisting page lets them do (I4.1), within
 * the table: shortlist a longlisted candidate, reject a longlisted or
 * shortlisted one, with the regret notice. Batch I5 (SEC-3) replaces this
 * with the approved permission matrix.
 */
export function bulkActionsFor(role: string | undefined): BulkAction[] {
  if (role === 'admin' || role === 'recruiter') return STAFF_FULL_SET.map((k) => BULK_ACTIONS[k]);
  if (role === 'hiring-manager') {
    return [
      { ...BULK_ACTIONS['move-shortlist'], from: ['longlisted'] },
      { ...BULK_ACTIONS.reject, from: ['longlisted', 'shortlisted'], notifyEach: true },
    ];
  }
  return [];
}

export interface BulkCandidate {
  id: string;
  status: ApplicationStatus;
}

export interface BulkSkip {
  id: string;
  reason: string;
}

export interface BulkPlan {
  move: string[];
  skipped: BulkSkip[];
}

function stageWord(status: ApplicationStatus): string {
  return status === 'applied' ? 'New' : APPLICATION_STATUS_LABELS[status].toLowerCase();
}

/**
 * Why one candidate can't make the move, or null when they can. `among` is
 * the set of actions the user has, so a hint never points at one they lack
 * (audit C8b #5: an HM was told to "use Return to Shortlist").
 */
export function skipReason(
  candidate: BulkCandidate,
  action: BulkAction,
  hasScheduledInterview = false,
  among: BulkAction[] = Object.values(BULK_ACTIONS),
): string | null {
  const { status } = candidate;
  if (status === action.to) return `already ${stageWord(status)}`;
  if (BULK_LOCKED_STATUSES.includes(status)) return `at ${APPLICATION_STATUS_LABELS[status]}: never moved by a bulk action`;
  if (!action.from.includes(status)) {
    // Point at another action that would do it, when there is one (never at
    // this one: a role's narrower copy, e.g. the HM's Move to Shortlist).
    const other = among.find((a) => a.key !== action.key && a.to === action.to && a.from.includes(status));
    return other
      ? `at ${APPLICATION_STATUS_LABELS[status]}: use ${other.label}`
      : `at ${APPLICATION_STATUS_LABELS[status]}: not moved by ${action.label}`;
  }
  if (action.skipIfScheduledInterview && hasScheduledInterview) return 'has a scheduled interview';
  return null;
}

/** Splits the selection into who moves and who is skipped (with why). */
export function planBulkMove(
  candidates: BulkCandidate[],
  action: BulkAction,
  scheduledInterviewIds: ReadonlySet<string> = new Set(),
  among?: BulkAction[],
): BulkPlan {
  const plan: BulkPlan = { move: [], skipped: [] };
  for (const c of candidates) {
    const reason = skipReason(c, action, scheduledInterviewIds.has(c.id), among);
    if (reason) plan.skipped.push({ id: c.id, reason });
    else plan.move.push(c.id);
  }
  return plan;
}

/**
 * Why nobody selected can take this action, or null when at least one can
 * (the bar greys the action out with this as its reason). The scheduled-
 * interview check needs a read, so it is left to the confirmation.
 */
export function unavailableReason(candidates: BulkCandidate[], action: BulkAction, among?: BulkAction[]): string | null {
  if (candidates.length === 0) return null;
  const reasons = candidates.map((c) => skipReason(c, action, false, among));
  if (reasons.some((r) => r === null)) return null;
  const distinct = [...new Set(reasons)];
  return distinct.length === 1 ? `all ${distinct[0]}` : 'none of the selected candidates can take this';
}

function candidatesWord(n: number): string {
  return `${n} candidate${n === 1 ? '' : 's'}`;
}

/** Groups skip reasons: "2 already longlisted, 1 at Offer: never moved by a bulk action". */
export function summariseSkips(skipped: BulkSkip[]): string {
  const counts = new Map<string, number>();
  for (const s of skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  return [...counts].map(([reason, n]) => `${n} ${reason}`).join('; ');
}

/**
 * The confirmation, counting the whole selection:
 * "Move 5 candidates to Longlist? 2 will be skipped (already longlisted)."
 */
export function confirmMessage(action: BulkAction, plan: BulkPlan): string {
  const n = candidatesWord(plan.move.length + plan.skipped.length);
  const question =
    action.key === 'reject'
      ? `Reject ${n}?`
      : action.back
        ? `Return ${n} to ${action.back.stage}?`
        : `Move ${n} to ${action.label.replace(/^Move to /, '')}?`;
  if (plan.skipped.length === 0) return question;
  const reasons = [...new Set(plan.skipped.map((s) => s.reason))];
  const why = reasons.length === 1 ? reasons[0] : summariseSkips(plan.skipped);
  return `${question} ${plan.skipped.length} will be skipped (${why}).`;
}

/** The result: "3 candidates moved to New. 1 skipped: at Offer: never moved by a bulk action." */
export function resultMessage(action: BulkAction, moved: number, skipped: BulkSkip[]): string {
  const target = action.back ? action.back.stage : APPLICATION_STATUS_LABELS[action.to];
  const head = `${candidatesWord(moved)} moved to ${target}.`;
  return skipped.length ? `${head} ${skipped.length} skipped: ${summariseSkips(skipped)}.` : head;
}

/**
 * The action a role may take, by key: the service looks it up here rather
 * than trusting a caller-built action (audit C8b #4).
 */
export function bulkActionFor(role: string | undefined, key: BulkActionKey): BulkAction | null {
  return bulkActionsFor(role).find((a) => a.key === key) ?? null;
}
