import { describe, it, expect } from 'vitest';
// CommonJS module from functions/: SEC-3 F6, the HM scope check in shareCandidateProfiles.
import { outOfScopeApplicationIds } from '../functions/shareScope.js';

const jobs = new Map<string, { hiringTeamIds?: unknown }>([
  ['JOB-IN', { hiringTeamIds: ['hm1', 'rec'] }],
  ['JOB-OUT', { hiringTeamIds: ['hm2'] }],
  ['JOB-LEGACY', {}],
]);
const apps = [
  { id: 'A-IN', jobId: 'JOB-IN' },
  { id: 'A-OUT', jobId: 'JOB-OUT' },
  { id: 'A-LEGACY', jobId: 'JOB-LEGACY' },
  { id: 'A-NOJOB', jobId: 'JOB-GONE' },
];

describe('SEC-3 F6: shareCandidateProfiles scope', () => {
  it('F6 allow: recruiters and admins may share any application', () => {
    expect(outOfScopeApplicationIds({ uid: 'rec', role: 'recruiter' }, apps, jobs)).toEqual([]);
    expect(outOfScopeApplicationIds({ uid: 'adm', role: 'admin' }, apps, jobs)).toEqual([]);
  });

  it('F6 allow: an HM shares applications on jobs whose team includes them', () => {
    expect(outOfScopeApplicationIds({ uid: 'hm1', role: 'hiring-manager' }, [apps[0]], jobs)).toEqual([]);
  });

  it('F6 deny: an HM is refused every application outside scope, missing jobs and un-backfilled jobs included', () => {
    expect(outOfScopeApplicationIds({ uid: 'hm1', role: 'hiring-manager' }, apps, jobs)).toEqual(['A-OUT', 'A-LEGACY', 'A-NOJOB']);
  });

  it('F6 deny: any other role is refused everything', () => {
    expect(outOfScopeApplicationIds({ uid: 'c', role: 'candidate' }, [apps[0]], jobs)).toEqual(['A-IN']);
  });
});
