/**
 * Whether saving a job should email the job-alert subscribers (C3, audit I4
 * #3 and #4). Only when the job goes live for the first time (a new job, or
 * a draft published) and only when the public can see it: the alert links
 * to /jobs/<id>, which firestore.rules let the public read for external,
 * non-confidential, career-site adverts only. A confidential or internal
 * job must not be announced (its title would leak), and an edit to a job
 * that is already live is not a new job.
 */
export interface JobAlertCheck {
  /** The status the save writes. */
  newStatus: string;
  /** The status before this save; undefined for a new job. */
  previousStatus?: string;
  isConfidential: boolean;
  showOnCareerSite: boolean;
  advertType: 'internal' | 'external';
}

export function shouldSendJobAlert(job: JobAlertCheck): boolean {
  const firstPublish = job.previousStatus === undefined || job.previousStatus === 'Draft';
  const publicAdvert = !job.isConfidential && job.showOnCareerSite && job.advertType === 'external';
  return job.newStatus === 'Active' && firstPublish && publicAdvert;
}
