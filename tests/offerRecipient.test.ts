import { describe, it, expect } from 'vitest';
// The Cloud Function's copy (CommonJS, no requires) and the client's copy.
import { chooseOfferResponseRecipient as server } from '../functions/offerRecipient.js';
import { chooseOfferResponseRecipient as client } from '../src/lib/offerRecipient';

const hm = (id: string) => ({ id, role: 'hiring-manager' });
const rec = (id: string) => ({ id, role: 'recruiter' });

const cases: { name: string; input: Parameters<typeof client>[0]; expected: ReturnType<typeof client> }[] = [
  {
    name: "the offer's approver, when a hiring manager, beats everything (a panel HM first on the team included)",
    input: { approver: hm('approver'), requisitionHmId: 'req-hm', job: { hiringManagerId: 'job-hm', hiringTeam: [hm('panel-hm')] } },
    expected: { id: 'approver', source: 'approver' },
  },
  {
    name: 'an approver who is not a hiring manager (an admin) is skipped: the requisition HM',
    input: { approver: { id: 'admin', role: 'admin' }, requisitionHmId: 'req-hm', job: { hiringTeam: [hm('panel-hm')] } },
    expected: { id: 'req-hm', source: 'requisition' },
  },
  {
    name: "no approver: the requisition's hiring manager, not the first HM on the team",
    input: { approver: null, requisitionHmId: 'req-hm', job: { hiringTeam: [hm('panel-hm'), hm('req-hm')] } },
    expected: { id: 'req-hm', source: 'requisition' },
  },
  {
    name: "no requisition: the job's own hiringManagerId",
    input: { job: { hiringManagerId: 'job-hm', hiringTeam: [hm('panel-hm')] } },
    expected: { id: 'job-hm', source: 'job' },
  },
  {
    name: 'only then the first HM on the team (recruiters skipped)',
    input: { job: { hiringTeam: [rec('r1'), hm('team-hm')], coordinatorId: 'coord' } },
    expected: { id: 'team-hm', source: 'team' },
  },
  {
    name: 'no HM anywhere: the coordinator',
    input: { job: { hiringTeam: [rec('r1')], coordinatorId: 'coord', createdBy: 'creator' } },
    expected: { id: 'coord', source: 'coordinator' },
  },
  {
    name: 'then whoever created the job',
    input: { job: { createdBy: 'creator' } },
    expected: { id: 'creator', source: 'creator' },
  },
  {
    name: 'nothing resolves: null (the caller skips)',
    input: { approver: { role: 'hiring-manager' }, job: { hiringTeam: [{ role: 'hiring-manager' }] } },
    expected: null,
  },
];

describe('OFF-2 (I6 follow-up F2): who hears about the answer to an offer', () => {
  for (const c of cases) {
    it(`server: ${c.name}`, () => expect(server(c.input)).toEqual(c.expected));
    it(`client: ${c.name}`, () => expect(client(c.input)).toEqual(c.expected));
  }
});
