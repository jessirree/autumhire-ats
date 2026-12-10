import { describe, expect, it } from 'vitest';
import {
  BULK_ACTIONS,
  BULK_LOCKED_STATUSES,
  bulkActionFor,
  bulkActionsFor,
  confirmMessage,
  planBulkMove,
  resultMessage,
  skipReason,
  unavailableReason,
  type BulkCandidate,
} from '../src/lib/bulkTransitions';
import type { ApplicationStatus } from '../src/services/applicationService';

const ALL: ApplicationStatus[] = ['applied', 'longlisted', 'shortlisted', 'interview', 'offer', 'hired', 'regretted', 'rejected', 'withdrawn'];
const at = (id: string, status: ApplicationStatus): BulkCandidate => ({ id, status });

/** The statuses an action accepts, read back through skipReason. */
function allowedFrom(key: keyof typeof BULK_ACTIONS): ApplicationStatus[] {
  return ALL.filter((s) => skipReason(at('x', s), BULK_ACTIONS[key]) === null);
}

describe('bulk transition table (C8b.1)', () => {
  it('the three move-back actions accept exactly the specified sources', () => {
    expect(allowedFrom('return-new')).toEqual(['longlisted', 'shortlisted']);
    expect(allowedFrom('return-longlist')).toEqual(['shortlisted']);
    expect(allowedFrom('return-shortlist')).toEqual(['interview']);
  });

  it('forward moves only go from an earlier open stage', () => {
    expect(allowedFrom('move-longlist')).toEqual(['applied']);
    expect(allowedFrom('move-shortlist')).toEqual(['applied', 'longlisted']);
    expect(allowedFrom('move-interview')).toEqual(['applied', 'longlisted', 'shortlisted']);
    expect(allowedFrom('reject')).toEqual(['applied', 'longlisted', 'shortlisted', 'interview']);
  });

  it('no bulk action moves a candidate at Offer, Hired, Rejected, Regretted or Withdrawn', () => {
    expect(BULK_LOCKED_STATUSES.sort()).toEqual(['hired', 'offer', 'regretted', 'rejected', 'withdrawn']);
    for (const action of Object.values(BULK_ACTIONS)) {
      for (const s of BULK_LOCKED_STATUSES) expect(skipReason(at('x', s), action), `${action.key} from ${s}`).not.toBeNull();
    }
  });

  it('Return to Shortlist skips a candidate with a scheduled interview, and says why', () => {
    const plan = planBulkMove([at('a', 'interview'), at('b', 'interview')], BULK_ACTIONS['return-shortlist'], new Set(['b']));
    expect(plan.move).toEqual(['a']);
    expect(plan.skipped).toEqual([{ id: 'b', reason: 'has a scheduled interview' }]);
  });

  it('skips, never fails, with a reason per candidate', () => {
    const plan = planBulkMove(
      [at('l1', 'longlisted'), at('l2', 'longlisted'), at('s1', 'shortlisted'), at('o1', 'offer'), at('n1', 'applied')],
      BULK_ACTIONS['return-new'],
    );
    expect(plan.move).toEqual(['l1', 'l2', 's1']);
    expect(plan.skipped).toEqual([
      { id: 'o1', reason: 'at Offer: never moved by a bulk action' },
      { id: 'n1', reason: 'already New' },
    ]);
  });

  it('points at the action that would do it', () => {
    expect(skipReason(at('x', 'shortlisted'), BULK_ACTIONS['move-longlist'])).toBe('at Shortlisted: use Return to Longlist');
    expect(skipReason(at('x', 'interview'), BULK_ACTIONS['move-shortlist'])).toBe('at Interview: use Return to Shortlist');
  });

  it('hiring managers keep their Shortlisting-page scope: shortlist a longlisted candidate, reject with notice', () => {
    const hm = bulkActionsFor('hiring-manager');
    expect(hm.map((a) => a.key)).toEqual(['move-shortlist', 'reject']);
    expect(hm[0].from).toEqual(['longlisted']);
    expect(hm[1]).toMatchObject({ from: ['longlisted', 'shortlisted'], notifyEach: true });
    // Their narrower Move to Shortlist never points at itself.
    expect(skipReason(at('x', 'applied'), hm[0])).toBe('at New: not moved by Move to Shortlist');
    expect(bulkActionsFor('recruiter').map((a) => a.key)).toContain('return-shortlist');
    expect(bulkActionsFor('candidate')).toEqual([]);
  });

  it("never points a role at an action it doesn't have (audit C8b #5)", () => {
    const hm = bulkActionsFor('hiring-manager');
    // Positive control: with the full set the hint is there.
    expect(skipReason(at('x', 'interview'), hm[0])).toBe('at Interview: use Return to Shortlist');
    expect(skipReason(at('x', 'interview'), hm[0], false, hm)).toBe('at Interview: not moved by Move to Shortlist');
    expect(unavailableReason([at('x', 'interview')], hm[0], hm)).toBe('all at Interview: not moved by Move to Shortlist');
  });

  it('the service looks the action up by key for the role (audit C8b #4)', () => {
    expect(bulkActionFor('recruiter', 'return-new')).toBe(BULK_ACTIONS['return-new']);
    expect(bulkActionFor('hiring-manager', 'return-new')).toBeNull();
    expect(bulkActionFor('hiring-manager', 'reject')).toMatchObject({ notifyEach: true, from: ['longlisted', 'shortlisted'] });
    expect(bulkActionFor(undefined, 'reject')).toBeNull();
  });
});

describe('bulk messages (C8b.2)', () => {
  it('greys out an action nobody selected can take, with the reason', () => {
    const allLong = [at('a', 'longlisted'), at('b', 'longlisted')];
    expect(unavailableReason(allLong, BULK_ACTIONS['move-longlist'])).toBe('all already longlisted');
    // One candidate who can take it keeps the action available.
    expect(unavailableReason([...allLong, at('c', 'applied')], BULK_ACTIONS['move-longlist'])).toBeNull();
    expect(unavailableReason([at('a', 'offer'), at('b', 'applied')], BULK_ACTIONS['return-new'])).toBe(
      'none of the selected candidates can take this',
    );
  });

  it('words the confirmation as in the brief', () => {
    const plan = planBulkMove(
      [at('a', 'applied'), at('b', 'applied'), at('c', 'applied'), at('d', 'longlisted'), at('e', 'longlisted')],
      BULK_ACTIONS['move-longlist'],
    );
    expect(confirmMessage(BULK_ACTIONS['move-longlist'], plan)).toBe('Move 5 candidates to Longlist? 2 will be skipped (already longlisted).');
    expect(confirmMessage(BULK_ACTIONS['return-new'], { move: ['a'], skipped: [] })).toBe('Return 1 candidate to New?');
  });

  it('reports moved and skipped counts', () => {
    expect(resultMessage(BULK_ACTIONS['return-new'], 3, [{ id: 'o', reason: 'at Offer: never moved by a bulk action' }])).toBe(
      '3 candidates moved to New. 1 skipped: 1 at Offer: never moved by a bulk action.',
    );
    expect(resultMessage(BULK_ACTIONS['move-longlist'], 1, [])).toBe('1 candidate moved to Longlisted.');
  });
});
