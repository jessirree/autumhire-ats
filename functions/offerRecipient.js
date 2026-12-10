/**
 * Who hears about a candidate's answer to an offer (I6 follow-up F2, I6 audit
 * #2). Since I6.0 an HM put on a panel or named offer approver joins the
 * job's hiringTeam, so "the first hiring manager on the team" can be a panel
 * member rather than the job's hiring manager. In order:
 *   1. the offer's named approver, if they are a hiring manager;
 *   2. the hiring manager of the requisition the job was posted from;
 *   3. the job's own hiringManagerId, if the job has one;
 *   4. only then the first hiring manager on the job's team (logged);
 *   5. then the job's coordinator, then whoever created it (logged).
 * Returns { id, source } or null (the caller skips rather than guessing).
 *
 * Pure, no requires: unit-tested from the root suite (tests/offerRecipient.test.ts).
 * src/lib/offerRecipient.ts is the same rule for the client's staff-recorded
 * decision (OffersPage); the test runs one table of cases against both.
 */
const isId = (x) => typeof x === 'string' && x.length > 0;

function chooseOfferResponseRecipient({ approver, requisitionHmId, job }) {
  if (approver && isId(approver.id) && approver.role === 'hiring-manager') return { id: approver.id, source: 'approver' };
  if (isId(requisitionHmId)) return { id: requisitionHmId, source: 'requisition' };
  if (!job) return null;
  if (isId(job.hiringManagerId)) return { id: job.hiringManagerId, source: 'job' };
  const teamHm = (Array.isArray(job.hiringTeam) ? job.hiringTeam : []).find((m) => m && m.role === 'hiring-manager' && isId(m.id));
  if (teamHm) return { id: teamHm.id, source: 'team' };
  if (isId(job.coordinatorId)) return { id: job.coordinatorId, source: 'coordinator' };
  if (isId(job.createdBy)) return { id: job.createdBy, source: 'creator' };
  return null;
}

/** Sources that are a guess rather than a named hiring manager; the caller logs these. */
const FALLBACK_SOURCES = ['team', 'coordinator', 'creator'];

module.exports = { chooseOfferResponseRecipient, FALLBACK_SOURCES };
