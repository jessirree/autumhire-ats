import { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Search, Download, Archive, ArchiveRestore, X, FileSpreadsheet, Loader2, Send, Video } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../components/ui/tooltip';
import { sortRows, useTableSort } from '../../lib/tableSort';
import { ApplicantTable, applicantSortColumns, type ApplicantSortKey } from '../../components/ats/ApplicantTable';
import { BulkStatusBar, bulkStatusActionsFor } from '../../components/ats/BulkStatusBar';
import { computeMatch, MatchResult } from '../../lib/matching';
import { MATCHING_ENABLED, VIDEO_INTERVIEWS_ENABLED } from '../../config/features';
import { useAuth } from '../../context/AuthContext';
import {
  Application,
  ApplicationStatus,
  getAllApplications,
  getApplicationsForJob,
  setApplicationsArchived,
} from '../../services/applicationService';
import { Job, getJobById, getJobs } from '../../services/jobService';
import { CandidateProfile, getCandidateProfile } from '../../services/profileService';
import { exportApplicationsCsv } from '../../lib/exportApplicationsCsv';
import { nothingToExport, statusSelectionLabel } from '../../lib/exportByStatus';
import { ExportStatusPicker } from '../../components/ats/ExportStatusPicker';
import { ShareProfilesDialog } from '../../components/ats/ShareProfilesDialog';
import { exportApplicationsXlsx } from '../../lib/exportApplicationsXlsx';
import { getInterviewsForJob } from '../../services/interviewService';
import { logAudit } from '../../services/auditService';
import { DownloadCvsButton } from '../../components/ats/DownloadCvsButton';
import { APPLICATION_STATUS_LABELS } from '../../lib/statusLabel';
import { canInviteToVideo } from '../../lib/permissions';
import { InviteDialog } from './videoInterview/InviteDialog';

interface ApplicationsPageProps {
  /** `returnQuery` is this page's current query string, so "Back to Applications" can restore it. */
  onViewCandidate: (id: string, returnQuery: string) => void;
}

export function ApplicationsPage({ onViewCandidate }: ApplicationsPageProps) {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const jobFilterId = searchParams.get('job');
  // B: these four used to be component state and died the moment the user
  // opened a candidate. The job filter already lived in the URL (?job=) and
  // survived a reload — same pattern, same reason, applied to the rest so a
  // filtered view is a URL a recruiter can bookmark or send on, not just
  // something that happens to survive this one filter.
  const searchTerm = searchParams.get('q') ?? '';
  const statusFilter = searchParams.get('status') ?? '';
  const departmentFilter = searchParams.get('department') ?? '';
  const showArchived = searchParams.get('archived') === '1';
  const [filterJob, setFilterJob] = useState<Job | null>(null);
  // Every job, for the filter dropdown — independent of jobFilterId/the
  // applications query, since once a job filter is active the loaded
  // applications are already narrowed to that one job and can't be used
  // to derive the full list the way `departments` below derives from them.
  const [allJobs, setAllJobs] = useState<Job[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  // Candidate-matching spec §2.4: a row's match score/flag needs that
  // application's Job (requirements + linked questions) and the
  // candidate's current capability profile — neither is denormalized onto
  // Application, so both are fetched in load() below, deduped and in
  // parallel across however many jobs/candidates are in view.
  const [jobsById, setJobsById] = useState<Record<string, Job>>({});
  const [profilesByCandidateId, setProfilesByCandidateId] = useState<Record<string, CandidateProfile>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedApplications, setSelectedApplications] = useState<string[]>([]);
  const [archiving, setArchiving] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  // C14: which statuses the CSV and Excel exports include (empty = all).
  const [exportStatuses, setExportStatuses] = useState<ApplicationStatus[]>([]);
  // I4.3 (C9, LL-9): share the selected candidates with their documents.
  const [shareOpen, setShareOpen] = useState(false);
  // VI5.3: invite the selected candidates to a video interview (M45: recruiters and admins).
  const [videoInviteOpen, setVideoInviteOpen] = useState(false);
  const [videoInvited, setVideoInvited] = useState(false);
  const { sortKey, sortDir, toggleSort } = useTableSort<ApplicantSortKey>('appliedAt', 'desc', ['candidateName']);

  const updateParam = (key: string, value: string | null) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  };

  const setSearchTerm = (v: string) => updateParam('q', v || null);
  const setStatusFilter = (v: string) => updateParam('status', v || null);
  const setDepartmentFilter = (v: string) => updateParam('department', v || null);
  const setShowArchived = (v: boolean) => updateParam('archived', v ? '1' : null);

  const clearJobFilter = () => updateParam('job', null);

  const load = () => {
    setLoading(true);
    setError(null);
    Promise.all([
      jobFilterId ? getApplicationsForJob(jobFilterId) : getAllApplications(showArchived),
      jobFilterId ? getJobById(jobFilterId) : Promise.resolve(null),
    ])
      .then(async ([apps, job]) => {
        const visibleApps = jobFilterId
          ? apps.filter((a) => (showArchived ? a.archived : !a.archived))
          : showArchived
            ? apps.filter((a) => a.archived)
            : apps;
        setApplications(visibleApps);
        setFilterJob(job);

        // Fetched together with the applications themselves, before
        // setLoading(false), so the table never renders with match cells
        // that pop in a moment later. Skipped entirely while matching is
        // gated (src/config/features.ts) — these two fetches exist only
        // to feed matchByAppId below, nothing else on this page reads them.
        if (MATCHING_ENABLED) {
          const uniqueJobIds = [...new Set(visibleApps.map((a) => a.jobId))];
          const uniqueCandidateIds = [...new Set(visibleApps.map((a) => a.candidateId))];
          const [jobs, profiles] = await Promise.all([
            Promise.all(uniqueJobIds.map((id) => (job && id === job.id ? Promise.resolve(job) : getJobById(id)))),
            Promise.all(uniqueCandidateIds.map((id) => getCandidateProfile(id))),
          ]);
          setJobsById(
            Object.fromEntries(
              uniqueJobIds.map((id, i) => [id, jobs[i]] as const).filter((entry): entry is [string, Job] => !!entry[1])
            )
          );
          setProfilesByCandidateId(Object.fromEntries(uniqueCandidateIds.map((id, i) => [id, profiles[i]])));
        }
      })
      .catch((err: any) => {
        console.error('Failed to load applications', err);
        setError(err?.message || 'Failed to load applications.');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setSelectedApplications([]);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showArchived, jobFilterId]);

  // Fetched once, not per job-filter change — this populates the dropdown
  // itself, not the filtered results.
  useEffect(() => {
    getJobs(true, user ?? undefined).then(setAllJobs).catch(() => {});
  }, []);

  // Drop selections when the visible set changes so a bulk action can never
  // act on rows the user can no longer see.
  useEffect(() => {
    setSelectedApplications([]);
  }, [searchTerm, statusFilter, departmentFilter]);

  const departments = Array.from(new Set(applications.map((a) => a.department).filter(Boolean)));

  // Computed once per render from already-loaded data (candidate-matching
  // spec §7: arithmetic over data the page already loads) — not stored
  // anywhere, see src/lib/matching.ts's own header comment for why.
  const matchByAppId = useMemo(() => {
    const map: Record<string, MatchResult> = {};
    if (!MATCHING_ENABLED) return map;
    for (const app of applications) {
      const job = jobsById[app.jobId];
      if (!job) continue;
      map[app.id] = computeMatch(
        {
          minYearsExperience: job.minYearsExperience,
          minEducation: job.minEducation,
          requiredSkillIds: job.requiredSkillIds,
          workAuthorizationRequired: job.workAuthorizationRequired,
        },
        profilesByCandidateId[app.candidateId] ?? {},
        job.questions ?? [],
        app.answers ?? []
      );
    }
    return map;
  }, [applications, jobsById, profilesByCandidateId]);

  const SORT_COLUMNS = useMemo(() => applicantSortColumns(matchByAppId), [matchByAppId]);

  const filteredApplications = sortRows(
    applications.filter((app) => {
      const matchesSearch =
        app.candidateName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        app.jobTitle.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesStatus = !statusFilter || app.status.toLowerCase() === statusFilter.toLowerCase();
      const matchesDepartment = !departmentFilter || app.department === departmentFilter;
      return matchesSearch && matchesStatus && matchesDepartment;
    }),
    SORT_COLUMNS,
    sortKey,
    sortDir
  );

  const toggleSelection = (id: string) => {
    setSelectedApplications((prev) =>
      prev.includes(id) ? prev.filter((appId) => appId !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    if (selectedApplications.length === filteredApplications.length) {
      setSelectedApplications([]);
    } else {
      setSelectedApplications(filteredApplications.map((app) => app.id));
    }
  };

  // The CSV is what the page shows (search, status, department filters),
  // narrowed by the export picker; the Excel is the whole job (as before I4).
  const handleExportCsv = async () => {
    if (!user) return;
    try {
      const count = exportApplicationsCsv(filteredApplications, exportStatuses);
      if (count === 0) return void toast.warning(nothingToExport(exportStatuses, true));
      await logAudit(
        user,
        'update',
        'Application',
        filterJob?.id ?? 'all-jobs',
        `Exported ${count} application(s) (${statusSelectionLabel(exportStatuses)}) to CSV${filterJob ? ` for "${filterJob.title}"` : ''}`
      );
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to export to CSV.');
    }
  };

  const handleExportXlsx = async () => {
    if (!user || !filterJob) return;
    setExportingXlsx(true);
    try {
      // C13: the job's interviews, with scores resolved the same way the
      // Interviews page reads them, for the "Panel comments" sheet.
      const interviews = await getInterviewsForJob(filterJob.id, { scores: true });
      const count = await exportApplicationsXlsx(filterJob, applications, interviews, exportStatuses);
      if (count === 0) return void toast.warning(nothingToExport(exportStatuses));
      await logAudit(
        user,
        'update',
        'Job',
        filterJob.id,
        `Exported ${count} application(s) (${statusSelectionLabel(exportStatuses)}) to Excel for "${filterJob.title}"`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Failed to export to Excel.');
    } finally {
      setExportingXlsx(false);
    }
  };

  const handleArchiveSelected = async (archived: boolean) => {
    if (!user || selectedApplications.length === 0) return;
    setArchiving(true);
    try {
      await setApplicationsArchived(selectedApplications, archived, user);
      toast.success(
        `${selectedApplications.length} candidate file(s) ${archived ? 'archived' : 'restored to active'}.`
      );
      setSelectedApplications([]);
      load();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update archive status.');
    } finally {
      setArchiving(false);
    }
  };

  // Shared by both per-job exports below: Excel needs the job's own
  // screening questions for its column matrix, same as the CV zip needs a
  // single job's worth of files — neither makes sense across every job.
  const jobFilterDisabledReason = !jobFilterId
    ? 'Filter to a specific job first — downloading CVs across every job is not supported.'
    : !filterJob
      ? 'This job could not be found.'
      : undefined;
  const xlsxDisabledReason = !jobFilterId
    ? 'Filter to a specific job first — exporting to Excel across every job is not supported.'
    : !filterJob
      ? 'This job could not be found.'
      : undefined;

  return (
    <div className="p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex justify-between items-center bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-autumn-charcoal mb-2">Applications</h1>
          <p className="text-gray-500">Manage and review all candidate applications across your jobs.</p>
        </div>
        <div className="flex gap-3">
          <Button
            variant="outline"
            className={`gap-2 rounded-xl ${showArchived ? 'bg-orange-50 text-autumn-primary border-autumn-primary/40' : ''}`}
            onClick={() => setShowArchived(!showArchived)}
          >
            {showArchived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
            {showArchived ? 'Viewing Archived' : 'Show Archived'}
          </Button>
          <ExportStatusPicker className="rounded-xl" value={exportStatuses} onChange={setExportStatuses} />
          <Button variant="outline" className="gap-2 rounded-xl" onClick={handleExportCsv}>
            <Download className="size-4" />
            Export to CSV
          </Button>
          <DownloadCvsButton
            className="rounded-xl"
            job={
              filterJob
                ? { id: filterJob.id, referenceNumber: filterJob.referenceNumber, title: filterJob.title }
                : { id: jobFilterId ?? '', referenceNumber: '', title: '' }
            }
            applications={applications}
            disabledReason={jobFilterDisabledReason}
          />
          <TooltipProvider delayDuration={200}>
            {xlsxDisabledReason ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-block">
                    <Button variant="outline" className="gap-2 rounded-xl" disabled>
                      <FileSpreadsheet className="size-4" />
                      Export to Excel
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{xlsxDisabledReason}</TooltipContent>
              </Tooltip>
            ) : (
              <Button
                variant="outline"
                className="gap-2 rounded-xl"
                disabled={exportingXlsx}
                onClick={handleExportXlsx}
              >
                {exportingXlsx ? <Loader2 className="size-4 animate-spin" /> : <FileSpreadsheet className="size-4" />}
                Export to Excel
              </Button>
            )}
          </TooltipProvider>
        </div>
      </div>

      {jobFilterId && (
        <div className="flex items-center justify-between bg-blue-50 border border-blue-100 rounded-xl px-5 py-3">
          <p className="text-sm text-blue-900">
            Filtered to{' '}
            <span className="font-semibold">
              {filterJob ? `${filterJob.title} (${filterJob.referenceNumber})` : 'a job that could not be found'}
            </span>
            .
          </p>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={clearJobFilter}>
            <X className="size-3.5" />
            Clear filter
          </Button>
        </div>
      )}

      {/* Filters and Actions */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap gap-4 bg-gray-50/50">
          <div className="relative flex-1 min-w-[200px] max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search candidate or title..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary transition-all"
            />
          </div>

          <div className="flex gap-3">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary bg-white text-gray-700 font-medium"
            >
              <option value="">All Stages</option>
              {(['applied', 'longlisted', 'shortlisted', 'interview', 'offer', 'hired', 'rejected', 'regretted'] as const).map((s) => (
                <option key={s} value={s}>{APPLICATION_STATUS_LABELS[s]}</option>
              ))}
            </select>

            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="px-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary bg-white text-gray-700 font-medium"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>

            <select
              value={jobFilterId ?? ''}
              onChange={(e) => updateParam('job', e.target.value || null)}
              className="px-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary bg-white text-gray-700 font-medium"
            >
              <option value="">All Jobs</option>
              {/* Covers the brief window where allJobs hasn't resolved yet
                  but a ?job= param already selected one (arriving from the
                  Job Adverts page's "Applications" link) — filterJob loads
                  on its own, faster, via load()'s getJobById. */}
              {jobFilterId && filterJob && !allJobs.some((j) => j.id === jobFilterId) && (
                <option value={jobFilterId}>{filterJob.title} ({filterJob.referenceNumber})</option>
              )}
              {allJobs.map((j) => (
                <option key={j.id} value={j.id}>{j.title} ({j.referenceNumber})</option>
              ))}
            </select>
          </div>
        </div>

        <BulkStatusBar
          selected={applications.filter((a) => selectedApplications.includes(a.id))}
          actions={bulkStatusActionsFor(user?.role)}
          showStatusActions={!showArchived}
          onDone={() => {
            setSelectedApplications([]);
            load();
          }}
        >
          <Button onClick={() => setShareOpen(true)} size="sm" variant="outline" className="rounded-lg h-9 gap-2 border-gray-300">
            <Send className="size-4" />
            Send via Autumhire
          </Button>
          {VIDEO_INTERVIEWS_ENABLED && canInviteToVideo(user?.role) && !showArchived && (
            <Button onClick={() => setVideoInviteOpen(true)} size="sm" variant="outline" className="rounded-lg h-9 gap-2 border-gray-300">
              <Video className="size-4" />
              Video interview
            </Button>
          )}
          <Button
            onClick={() => handleArchiveSelected(!showArchived)}
            size="sm"
            variant="outline"
            disabled={archiving}
            className="rounded-lg h-9 gap-2 border-gray-300"
          >
            {showArchived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
            {showArchived ? 'Unarchive' : 'Archive'}
          </Button>
        </BulkStatusBar>
        <ShareProfilesDialog
          open={shareOpen}
          onOpenChange={setShareOpen}
          applications={applications.filter((a) => selectedApplications.includes(a.id))}
        />
        {VIDEO_INTERVIEWS_ENABLED && canInviteToVideo(user?.role) && (
          <InviteDialog
            open={videoInviteOpen}
            onOpenChange={(open) => {
              setVideoInviteOpen(open);
              // After the dialog's result is read: statuses may have moved to Interview.
              if (!open && videoInvited) {
                setVideoInvited(false);
                setSelectedApplications([]);
                load();
              }
            }}
            applications={applications.filter((a) => selectedApplications.includes(a.id))}
            onInvited={(res) => setVideoInvited(res.created.length > 0)}
          />
        )}

        <ApplicantTable
          applications={filteredApplications}
          totalCount={applications.length}
          selectedIds={selectedApplications}
          onToggle={toggleSelection}
          onToggleAll={toggleSelectAll}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={toggleSort}
          matchByAppId={matchByAppId}
          onView={(app) => onViewCandidate(app.id, searchParams.toString())}
          linkState={{ returnTo: `/recruiter/applications${searchParams.toString() ? `?${searchParams.toString()}` : ''}` }}
          loading={loading}
          error={error}
          onRetry={load}
        />
      </div>
    </div>
  );
}

