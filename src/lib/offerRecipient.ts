/**
 * Who hears about the answer to an offer (I6 follow-up F2). The same rule as
 * functions/offerRecipient.js (the Cloud Function's copy, for the candidate's
 * own answer); this one is for a decision staff record on the Offers page.
 * tests/offerRecipient.test.ts runs one table of cases against both.
 *
 * In order: the offer's approver if a hiring manager; the requisition's
 * hiring manager; the job's own hiringManagerId; only then the first hiring
 * manager on the team (since I6.0 possibly a panel member who joined), then
 * the coordinator, then the creator. The last three are fallbacks the caller
 * logs.
 */
export type OfferRecipientSource = 'approver' | 'requisition' | 'job' | 'team' | 'coordinator' | 'creator';

export interface OfferRecipientInput {
  approver?: { id?: string; role?: string } | null;
  requisitionHmId?: string | null;
  job?: {
    hiringManagerId?: string;
    hiringTeam?: { id?: string; role?: string }[];
    coordinatorId?: string;
    createdBy?: string;
  } | null;
}

const isId = (x: unknown): x is string => typeof x === 'string' && x.length > 0;

export function chooseOfferResponseRecipient({ approver, requisitionHmId, job }: OfferRecipientInput): { id: string; source: OfferRecipientSource } | null {
  if (approver && isId(approver.id) && approver.role === 'hiring-manager') return { id: approver.id, source: 'approver' };
  if (isId(requisitionHmId)) return { id: requisitionHmId, source: 'requisition' };
  if (!job) return null;
  if (isId(job.hiringManagerId)) return { id: job.hiringManagerId, source: 'job' };
  const teamHm = (Array.isArray(job.hiringTeam) ? job.hiringTeam : []).find((m) => m && m.role === 'hiring-manager' && isId(m.id));
  if (teamHm && isId(teamHm.id)) return { id: teamHm.id, source: 'team' };
  if (isId(job.coordinatorId)) return { id: job.coordinatorId, source: 'coordinator' };
  if (isId(job.createdBy)) return { id: job.createdBy, source: 'creator' };
  return null;
}

export const FALLBACK_SOURCES: readonly OfferRecipientSource[] = ['team', 'coordinator', 'creator'];
