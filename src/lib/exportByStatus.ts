// C14: export candidates by status. Pure helpers shared by the Excel and CSV
// exports on the Applications page and the staff job page.
//
// Filtering is on the STORED status ('applied'), never the label; the file
// name uses the label a person reads ("new"), since the client renamed
// Applied to New (C7) and a file called "-applied-" would not match the
// screen they exported it from.
import type { Application, ApplicationStatus } from '../services/applicationService';
import { APPLICATION_STATUS_LABELS, statusLabel } from './statusLabel';

// Pipeline order, from the label map (a type-only import of the service keeps
// Firebase out of the unit tests).
const ORDER = Object.keys(APPLICATION_STATUS_LABELS) as ApplicationStatus[];

/** An empty selection, or every status, means "all". */
export function isAllStatuses(statuses: readonly ApplicationStatus[]): boolean {
  return statuses.length === 0 || ORDER.every((s) => statuses.includes(s));
}

export function filterByStatuses<T extends Pick<Application, 'status'>>(
  applications: T[],
  statuses: readonly ApplicationStatus[],
): T[] {
  if (isAllStatuses(statuses)) return applications;
  return applications.filter((a) => statuses.includes(a.status));
}

/** "all", or the chosen statuses' labels in pipeline order, e.g. "longlisted-shortlisted". */
export function statusFileSuffix(statuses: readonly ApplicationStatus[]): string {
  if (isAllStatuses(statuses)) return 'all';
  return ORDER.filter((s) => statuses.includes(s))
    .map((s) => statusLabel(s).toLowerCase().replace(/[^a-z0-9]+/g, '-'))
    .join('-');
}

/** e.g. exportFileName('JOB-12-applications', ['shortlisted'], 'xlsx') → "JOB-12-applications-shortlisted-2026-12-10.xlsx". */
export function exportFileName(
  prefix: string,
  statuses: readonly ApplicationStatus[],
  ext: 'xlsx' | 'csv',
  date: Date = new Date(),
): string {
  return `${prefix}-${statusFileSuffix(statuses)}-${date.toISOString().slice(0, 10)}.${ext}`;
}

/** What the export control's button reads. */
export function statusSelectionLabel(statuses: readonly ApplicationStatus[]): string {
  if (isAllStatuses(statuses)) return 'All statuses';
  if (statuses.length === 1) return statusLabel(statuses[0]);
  return `${statuses.length} statuses`;
}

/**
 * The warning when an export would be empty (audit I4 #8): no header-only
 * file is downloaded. `pageFilters` when the on-page filters also narrow it.
 */
export function nothingToExport(statuses: readonly ApplicationStatus[], pageFilters = false): string {
  const which = isAllStatuses(statuses)
    ? 'No applications'
    : `No ${statuses.map((s) => statusLabel(s)).join(' or ')} applications`;
  return `${which}${pageFilters ? ' match the filters on this page' : ' on this job'}; nothing was exported.`;
}
