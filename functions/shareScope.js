// SEC-3 F6 (Wave I, batch I5 stage B): who may share which candidate
// profiles through shareCandidateProfiles. Recruiters and admins: any
// application. A hiring manager: only applications on jobs whose hiring team
// includes them (Jobs/{id}.hiringTeamIds, the same field firestore.rules'
// inScope() reads). Pure, so tests/shareScope.test.ts can check it directly.

/**
 * The ids of the applications this sender may NOT share (empty when every one is allowed).
 * @param {{ uid: string, role: string }} sender
 * @param {{ id: string, jobId?: string }[]} applications
 * @param {Map<string, { hiringTeamIds?: unknown } | undefined>} jobsById job data by id; a missing job is out of scope
 */
function outOfScopeApplicationIds(sender, applications, jobsById) {
  if (sender.role === 'admin' || sender.role === 'recruiter') return [];
  if (sender.role !== 'hiring-manager') return applications.map((a) => a.id);
  return applications
    .filter((a) => {
      const job = a.jobId ? jobsById.get(a.jobId) : undefined;
      const ids = job && Array.isArray(job.hiringTeamIds) ? job.hiringTeamIds : [];
      return !ids.includes(sender.uid);
    })
    .map((a) => a.id);
}

module.exports = { outOfScopeApplicationIds };
