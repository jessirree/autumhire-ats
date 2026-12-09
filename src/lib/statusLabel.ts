// One display-label map for application statuses (client request C7:
// "Applied" becomes "New"). The STORED value stays 'applied' — the
// Applications create rule (firestore.rules) and every query/filter key off
// it, so only what a person reads changes, never the data. Anything that
// shows a status to a person (badges, filter options, timelines, bulk menus,
// exports, reports, candidate pages) goes through statusLabel().
import type { ApplicationStatus } from '../services/applicationService';

export const APPLICATION_STATUS_LABELS: Record<ApplicationStatus, string> = {
  applied: 'New',
  longlisted: 'Longlisted',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  offer: 'Offer',
  hired: 'Hired',
  regretted: 'Regretted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

/**
 * What a person reads for a stored status. Application statuses map through
 * APPLICATION_STATUS_LABELS (case-insensitive); 'new' is accepted as an alias
 * of 'applied'. Anything else (job, interview, template statuses that share
 * StatusBadge) is returned unchanged.
 */
export function statusLabel(status: string | null | undefined): string {
  if (!status) return '';
  const key = status.toLowerCase();
  if (key === 'new') return APPLICATION_STATUS_LABELS.applied;
  return (APPLICATION_STATUS_LABELS as Record<string, string>)[key] ?? status;
}
