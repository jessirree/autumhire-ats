import type { Application, ApplicationStatus } from '../services/applicationService';
import { downloadCsv } from './exportCsv';
import { statusLabel } from './statusLabel';
import { exportFileName, filterByStatuses } from './exportByStatus';

export const APPLICATIONS_CSV_HEADERS = ['Candidate', 'Email', 'Phone', 'Job', 'Department', 'Date Applied', 'Score', 'Status', 'Gender', 'Nationality', 'City', 'Source'];

/** One CSV row per application; status as the label a person reads. */
export function applicationCsvRows(applications: Application[]): (string | number)[][] {
  return applications.map((a) => [
    a.candidateName, a.email, a.phone ?? '', a.jobTitle, a.department,
    a.appliedAt?.toDate ? a.appliedAt.toDate().toISOString().slice(0, 10) : '',
    a.prescreenScore, statusLabel(a.status), a.gender ?? '', a.nationality ?? '', a.city ?? '', a.source ?? '',
  ]);
}

/**
 * The Applications CSV (shared by the Applications page and the staff job
 * page). C14: only the chosen statuses (empty = all), named for them.
 * Returns how many rows were written.
 */
export function exportApplicationsCsv(
  applications: Application[],
  statuses: readonly ApplicationStatus[] = [],
  prefix = 'applications',
): number {
  const rows = filterByStatuses(applications, statuses);
  // Nothing to export: no header-only file. The caller says so.
  if (rows.length === 0) return 0;
  downloadCsv(exportFileName(prefix, statuses, 'csv'), APPLICATIONS_CSV_HEADERS, applicationCsvRows(rows));
  return rows.length;
}
