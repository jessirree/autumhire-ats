import { toast } from 'sonner';
import { AlertTriangle, Download, Search } from 'lucide-react';
import { Button } from '../ui/button';
import { StatusBadge } from './StatusBadge';
import { SortableHeader } from './SortableHeader';
import { CandidateNameLink } from './CandidateNameLink';
import type { SortColumn, SortDir } from '../../lib/tableSort';
import type { MatchResult } from '../../lib/matching';
import { MATCHING_ENABLED } from '../../config/features';
import type { Application } from '../../services/applicationService';
import { downloadUrlAs } from '../../lib/downloadBlob';
import { candidateDocumentFileName } from '../../lib/documentFileName';

// The applicant list shared by the Applications page and the staff job page
// (I4.1, C6/LL-3). Lifted out of ApplicationsPage unchanged so both screens
// run the same rows, selection and sorting rather than two copies.

export type ApplicantSortKey = 'candidateName' | 'appliedAt' | 'prescreenScore' | 'status' | 'matchScore' | 'matchFlag';

export function applicantSortColumns(
  matchByAppId: Record<string, MatchResult>,
): Record<ApplicantSortKey, SortColumn<Application>> {
  return {
    candidateName: { getValue: (a) => a.candidateName, type: 'string' },
    appliedAt: { getValue: (a) => a.appliedAt?.toMillis?.() ?? null },
    prescreenScore: { getValue: (a) => a.prescreenScore },
    status: { getValue: (a) => a.status, type: 'string' },
    // Null (not assessed) sorts last in both directions — tableSort's
    // existing convention, not something added for this column.
    matchScore: { getValue: (a) => matchByAppId[a.id]?.score ?? undefined },
    // 1 = flagged, 0 = met, undefined (not required/not assessed) sorts
    // last — descending brings "everyone failing work authorisation" to
    // the top in one click (spec §3.5).
    matchFlag: { getValue: (a) => (matchByAppId[a.id]?.hardCriterion.status === 'unmet' ? 1 : matchByAppId[a.id]?.hardCriterion.status === 'met' ? 0 : undefined) },
  };
}

interface ApplicantTableProps {
  /** The rows to show, already filtered and sorted by the page. */
  applications: Application[];
  /** All loaded rows before filtering, for "Showing x of y". */
  totalCount: number;
  selectedIds: string[];
  onToggle: (id: string) => void;
  onToggleAll: () => void;
  sortKey: ApplicantSortKey;
  sortDir: SortDir;
  onSort: (key: ApplicantSortKey) => void;
  matchByAppId?: Record<string, MatchResult>;
  onView: (application: Application) => void;
  /** Router state for the candidate-name link (where Back returns to). */
  linkState?: unknown;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  /** Hide the "Job Context" column where every row is the same job. */
  showJobColumn?: boolean;
  /** Hide the checkboxes for a viewer with no bulk action. */
  selectable?: boolean;
}

export function ApplicantTable({
  applications,
  totalCount,
  selectedIds,
  onToggle,
  onToggleAll,
  sortKey,
  sortDir,
  onSort,
  matchByAppId = {},
  onView,
  linkState,
  loading,
  error,
  onRetry,
  showJobColumn = true,
  selectable = true,
}: ApplicantTableProps) {
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-gray-50/80 border-b border-gray-100">
            <tr>
              {selectable && (
                <th className="px-6 py-4 text-left w-12">
                  <input
                    type="checkbox"
                    checked={selectedIds.length === applications.length && applications.length > 0}
                    onChange={onToggleAll}
                    aria-label="Select all candidates"
                    className="size-4 rounded border-gray-300 text-autumn-primary focus:ring-autumn-primary"
                  />
                </th>
              )}
              <SortableHeader label="Candidate" sortKey="candidateName" activeKey={sortKey} dir={sortDir} onSort={onSort} />
              {showJobColumn && (
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                  Job Context
                </th>
              )}
              <SortableHeader label="Date Applied" sortKey="appliedAt" activeKey={sortKey} dir={sortDir} onSort={onSort} />
              <SortableHeader label="Screening Score" sortKey="prescreenScore" activeKey={sortKey} dir={sortDir} onSort={onSort} />
              {MATCHING_ENABLED && (
                <>
                  <SortableHeader label="Match Score" sortKey="matchScore" activeKey={sortKey} dir={sortDir} onSort={onSort} />
                  <SortableHeader label="Work Auth" sortKey="matchFlag" activeKey={sortKey} dir={sortDir} onSort={onSort} />
                </>
              )}
              <SortableHeader label="Status" sortKey="status" activeKey={sortKey} dir={sortDir} onSort={onSort} />
              <th className="px-6 py-4 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 bg-white">
            {applications.map((app) => (
              <tr key={app.id} className="hover:bg-orange-50/30 transition-colors group">
                {selectable && (
                  <td className="px-6 py-4">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(app.id)}
                      onChange={() => onToggle(app.id)}
                      aria-label={`Select ${app.candidateName}`}
                      className="size-4 rounded border-gray-300 text-autumn-primary focus:ring-autumn-primary"
                    />
                  </td>
                )}
                <td className="px-6 py-4">
                  <div className="flex items-center gap-3">
                    <div className="size-10 bg-gradient-to-br from-orange-100 to-amber-100 text-autumn-charcoal rounded-full flex items-center justify-center font-bold shadow-sm">
                      {app.candidateName.charAt(0)}
                    </div>
                    <div className="flex flex-col">
                      <CandidateNameLink
                        applicationId={app.id}
                        name={app.candidateName}
                        className="font-bold text-gray-900"
                        state={linkState}
                      />
                      <span className="text-xs text-gray-500">{app.email}</span>
                    </div>
                  </div>
                </td>
                {showJobColumn && (
                  <td className="px-6 py-4">
                    <div className="flex flex-col">
                      <span className="text-sm font-medium text-gray-800">{app.jobTitle}</span>
                      <span className="text-xs text-gray-500">{app.department}</span>
                    </div>
                  </td>
                )}
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-600">
                  {app.appliedAt?.toDate
                    ? app.appliedAt.toDate().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                    : '—'}
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-gray-700 w-8">{app.prescreenScore}</span>
                    <div className="w-20 h-2 bg-gray-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${app.prescreenScore > 80 ? 'bg-green-500' : app.prescreenScore > 40 ? 'bg-amber-400' : 'bg-red-400'}`}
                        style={{ width: `${Math.min(app.prescreenScore, 100)}%` }}
                      />
                    </div>
                  </div>
                </td>
                {MATCHING_ENABLED && (
                  <>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {matchByAppId[app.id]?.score == null ? (
                        <span className="text-xs text-gray-400 italic">Not assessed</span>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-gray-700 w-8">{matchByAppId[app.id]!.score}</span>
                          <div className="w-20 h-2 bg-gray-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${matchByAppId[app.id]!.score! > 80 ? 'bg-green-500' : matchByAppId[app.id]!.score! > 40 ? 'bg-amber-400' : 'bg-red-400'}`}
                              style={{ width: `${Math.min(matchByAppId[app.id]!.score!, 100)}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {matchByAppId[app.id]?.hardCriterion.status === 'unmet' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-red-50 text-red-700 border border-red-200">
                          <AlertTriangle className="size-3" /> Flagged
                        </span>
                      ) : matchByAppId[app.id]?.hardCriterion.status === 'met' ? (
                        <span className="text-xs text-green-600">OK</span>
                      ) : matchByAppId[app.id]?.hardCriterion.status === 'not-assessed' ? (
                        <span className="text-xs text-gray-400 italic">Not assessed</span>
                      ) : (
                        <span className="text-xs text-gray-300">—</span>
                      )}
                    </td>
                  </>
                )}
                <td className="px-6 py-4 whitespace-nowrap">
                  <StatusBadge status={app.status} size="sm" />
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onView(app)}
                      className="h-8 border-gray-200 hover:bg-gray-50 hover:text-autumn-primary"
                    >
                      View
                    </Button>
                    {app.cvUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadUrlAs(app.cvUrl!, candidateDocumentFileName(app.candidateName, { kind: 'cv' }, app.cvFileName))
                            .catch((err: unknown) => toast.error(err instanceof Error ? err.message : 'Failed to download the CV.'))
                        }
                        className="p-1.5 hover:bg-orange-50 rounded-lg text-gray-400 hover:text-autumn-primary transition-colors"
                        title="Download CV"
                        aria-label={`Download CV for ${app.candidateName}`}
                      >
                        <Download className="size-4" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {loading && (
              <tr>
                <td colSpan={9} className="px-6 py-12 text-center text-gray-500">Loading applications…</td>
              </tr>
            )}
            {!loading && error && (
              <tr>
                <td colSpan={9} className="px-6 py-12 text-center">
                  <p className="text-red-600 font-medium mb-3">{error}</p>
                  <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
                </td>
              </tr>
            )}
            {!loading && !error && applications.length === 0 && (
              <tr>
                <td colSpan={9} className="px-6 py-12 text-center text-gray-500">
                  <div className="size-12 bg-gray-50 rounded-full flex items-center justify-center mx-auto mb-3">
                    <Search className="size-6 text-gray-400" />
                  </div>
                  <p className="text-lg font-medium text-gray-900">No applications found</p>
                  <p className="text-sm text-gray-500 mt-1">Try adjusting your filters or search term.</p>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="px-6 py-4 border-t border-gray-100 flex items-center justify-between bg-gray-50/50">
        <p className="text-sm font-medium text-gray-500">
          Showing <span className="text-gray-900">{applications.length}</span> of <span className="text-gray-900">{totalCount}</span> applications
        </p>
      </div>
    </>
  );
}
