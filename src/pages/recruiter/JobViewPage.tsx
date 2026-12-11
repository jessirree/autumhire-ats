import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Pencil, Briefcase, MapPin, Users, Download, FileSpreadsheet, Loader2, Send, Video } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { StatusBadge } from '../../components/ats/StatusBadge';
import { DutyBanner } from '../../components/ats/DutyBanner';
import { ApplicantTable, applicantSortColumns, type ApplicantSortKey } from '../../components/ats/ApplicantTable';
import { BulkStatusBar, bulkStatusActionsFor } from '../../components/ats/BulkStatusBar';
import { ExportStatusPicker } from '../../components/ats/ExportStatusPicker';
import { ShareProfilesDialog } from '../../components/ats/ShareProfilesDialog';
import { canSeeJobCandidates, canInviteToVideo } from '../../lib/permissions';
import { VIDEO_INTERVIEWS_ENABLED } from '../../config/features';
import { InviteDialog } from './videoInterview/InviteDialog';
import { candidateDetailPath } from '../../components/ats/CandidateNameLink';
import { JobKeywordsSection } from '../../components/ats/JobRequirementsSection';
import { useAuth } from '../../context/AuthContext';
import { sortRows, useTableSort } from '../../lib/tableSort';
import { sanitizeHtml } from '../../lib/sanitizeHtml';
import { APPLICATION_STATUS_LABELS } from '../../lib/statusLabel';
import { EDUCATION_LABELS } from '../../lib/education';
import { exportApplicationsCsv } from '../../lib/exportApplicationsCsv';
import { exportApplicationsXlsx } from '../../lib/exportApplicationsXlsx';
import { nothingToExport, statusSelectionLabel } from '../../lib/exportByStatus';
import { getInterviewsForJob } from '../../services/interviewService';
import { logAudit } from '../../services/auditService';
import {
  APPLICATION_STATUSES,
  Application,
  ApplicationStatus,
  getApplicationsForJob,
} from '../../services/applicationService';
import { Job, ScreeningQuestion, getJobById } from '../../services/jobService';
import { getRequisitionById } from '../../services/requisitionService';

const QUESTION_TYPE_LABELS: Record<ScreeningQuestion['type'], string> = {
  text: 'Free text',
  checkbox: 'Yes / No',
  dropdown: 'Multiple choice',
  number: 'Number',
  file: 'File upload',
  date: 'Date',
};

/** How a screening question is scored, in words, from its own rubric. */
export function questionScoringText(q: ScreeningQuestion): string {
  if (q.choices && q.choices.length > 0) {
    return q.choices.map((c) => `${c.label}: ${c.points} pts`).join(' · ');
  }
  if (q.expectedAnswer) {
    return `${q.score ?? 0} pts for "${q.expectedAnswer}"`;
  }
  if (q.score) return `Up to ${q.score} pts`;
  return 'Not scored';
}

function formatDate(value: { toDate?: () => Date } | string | null | undefined): string {
  if (!value) return '—';
  if (typeof value === 'string') return value;
  const d = value.toDate?.();
  return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}

/** Where Back goes when the page was opened without a returnTo. */
function fallbackFor(role: string | undefined): string {
  if (role === 'admin') return '/admin/dashboard';
  if (role === 'hiring-manager') return '/hiring/jobs';
  return '/recruiter/adverts';
}

/** The read-only job page for a staff role (App.tsx mounts it under each). */
export function jobViewPath(role: string | undefined, jobId: string): string | null {
  if (!jobId) return null;
  if (role === 'admin') return `/admin/jobs/${jobId}`;
  if (role === 'recruiter') return `/recruiter/jobs/${jobId}`;
  if (role === 'hiring-manager') return `/hiring/jobs/${jobId}`;
  return null;
}

/** The editor for roles that have one today; hiring managers have none. */
export function jobEditPath(role: string | undefined, jobId: string): string | null {
  if (role === 'admin') return `/admin/edit-job/${jobId}`;
  if (role === 'recruiter') return `/recruiter/post-job?edit=${jobId}`;
  return null;
}

interface JobViewPageProps {
  jobId: string;
}

/**
 * I4.1 (C6, LL-3): the read-only staff view of a job — description,
 * requirements, screening questions with their scoring, dates, applicant
 * counts by status and the applicant list with the bulk status actions the
 * viewer's role has. Mounted under every staff role's routes in App.tsx.
 */
export function JobViewPage({ jobId }: JobViewPageProps) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [job, setJob] = useState<Job | null>(null);
  const [grade, setGrade] = useState<string | null>(null);
  const [gradeFailed, setGradeFailed] = useState(false);
  const [applications, setApplications] = useState<Application[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<ApplicationStatus | ''>('');
  const { sortKey, sortDir, toggleSort } = useTableSort<ApplicantSortKey>('appliedAt', 'desc', ['candidateName']);
  // C14: the export's status selection (empty = all) and its busy flag.
  const [exportStatuses, setExportStatuses] = useState<ApplicationStatus[]>([]);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  // I4.3 (C9, LL-9): share the selected candidates with their documents.
  const [shareOpen, setShareOpen] = useState(false);
  // VI5.3: invite the selected candidates to a video interview (M45: recruiters and admins; hidden from HMs).
  const [videoInviteOpen, setVideoInviteOpen] = useState(false);
  const [videoInvited, setVideoInvited] = useState(false);
  // SEC-3 Q7 (I5): an HM not on this job's hiring team sees the job but not
  // its candidates (the rules refuse that read; this avoids asking).
  const [outOfScope, setOutOfScope] = useState(false);

  const load = () => {
    setLoading(true);
    setError(null);
    getJobById(jobId)
      .then(async (j) => {
        const visible = !!j && canSeeJobCandidates(user?.role, user?.id, j);
        const apps = visible ? await getApplicationsForJob(jobId) : [];
        return [j, apps, visible] as const;
      })
      .then(async ([j, apps, visible]) => {
        setJob(j);
        setOutOfScope(!!j && !visible);
        setApplications(apps.filter((a) => !a.archived));
        // JE-2 (I6.1): the job's own grade. Jobs saved before I6.1 have
        // none; for those, the requisition they were published from.
        // A failed read is logged and shown, not hidden as "no grade".
        if (j?.grade?.trim()) {
          setGradeFailed(false);
          setGrade(j.grade.trim());
          return;
        }
        let req = null;
        if (j?.requisitionId) {
          try {
            req = await getRequisitionById(j.requisitionId);
          } catch (err: unknown) {
            console.warn('Could not load the requisition for the grade', err);
            setGrade(null);
            setGradeFailed(true);
            return;
          }
        }
        setGradeFailed(false);
        setGrade(req?.grade || null);
      })
      .catch((err: unknown) => {
        console.error('Failed to load job', err);
        setError(err instanceof Error ? err.message : 'Failed to load this job.');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setSelectedIds([]);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  useEffect(() => setSelectedIds([]), [statusFilter]);

  const counts = useMemo(() => {
    const map = {} as Record<ApplicationStatus, number>;
    for (const s of APPLICATION_STATUSES) map[s] = 0;
    for (const a of applications) if (a.status in map) map[a.status] += 1;
    return map;
  }, [applications]);

  const visible = sortRows(
    applications.filter((a) => !statusFilter || a.status === statusFilter),
    applicantSortColumns({}),
    sortKey,
    sortDir,
  );

  const actions = bulkStatusActionsFor(user?.role);
  // Exports exist today on the recruiter's Applications page only; admins
  // get them here too. Hiring managers have none (the I5 matrix decides).
  const canExport = user?.role === 'admin' || user?.role === 'recruiter';

  const handleExportCsv = async () => {
    if (!user || !job) return;
    try {
      const count = exportApplicationsCsv(applications, exportStatuses, `${job.referenceNumber}-applications`);
      if (count === 0) return void toast.warning(nothingToExport(exportStatuses));
      await logAudit(user, 'update', 'Job', job.id, `Exported ${count} application(s) (${statusSelectionLabel(exportStatuses)}) to CSV for "${job.title}"`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to export to CSV.');
    }
  };

  const handleExportXlsx = async () => {
    if (!user || !job) return;
    setExportingXlsx(true);
    try {
      // The Panel comments sheet needs the scores only (C13).
      const interviews = await getInterviewsForJob(job.id, { scores: true });
      const count = await exportApplicationsXlsx(job, applications, interviews, exportStatuses);
      if (count === 0) return void toast.warning(nothingToExport(exportStatuses));
      await logAudit(user, 'update', 'Job', job.id, `Exported ${count} application(s) (${statusSelectionLabel(exportStatuses)}) to Excel for "${job.title}"`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to export to Excel.');
    } finally {
      setExportingXlsx(false);
    }
  };
  const editPath = jobEditPath(user?.role, jobId);
  const here = `${location.pathname}${location.search}`;
  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo ?? fallbackFor(user?.role);

  if (loading && !job) return <div className="p-8">Loading job…</div>;
  if (!job) {
    return (
      <div className="p-8">
        <p className="mb-3">{error ?? 'This job could not be found.'}</p>
        <Button variant="outline" onClick={() => navigate(returnTo)}>Back</Button>
      </div>
    );
  }

  const questions = job.questions ?? [];
  const hasRequirements =
    job.minYearsExperience != null || !!job.minEducation || (job.requiredSkillNames?.length ?? 0) > 0 || job.workAuthorizationRequired;

  return (
    <div className="p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <button onClick={() => navigate(returnTo)} className="flex items-center gap-2 text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          Back
        </button>
        {editPath && (
          <Button variant="outline" size="sm" className="gap-2" onClick={() => navigate(editPath)}>
            <Pencil className="size-4" /> Edit job
          </Button>
        )}
      </div>

      {/* SL-7: the HM's duties on every HM page, this one included. */}
      {user?.role === 'hiring-manager' && (
        <DutyBanner>
          Your duty here: read the job specification and its screening questions, and shortlist or reject
          candidates on jobs whose hiring team you are on.
        </DutyBanner>
      )}

      {/* Header */}
      <div className="bg-card rounded-lg border border-border p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-autumn-charcoal mb-1">{job.title}</h1>
            <p className="text-sm text-muted-foreground">
              {job.referenceNumber}
              {job.department ? ` · ${job.department}` : ''}
              {gradeFailed ? ' · Grade could not be loaded' : grade ? ` · Grade ${grade}` : ' · Not graded'}
            </p>
            <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground mt-3">
              <span className="flex items-center gap-1.5"><MapPin className="size-4" />{job.location || '—'}</span>
              <span className="flex items-center gap-1.5"><Briefcase className="size-4" />{job.jobType || '—'}{job.remoteType ? ` · ${job.remoteType}` : ''}</span>
            </div>
          </div>
          <StatusBadge status={job.status} />
        </div>
        <dl className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-6 text-sm">
          <div><dt className="text-muted-foreground">Posted</dt><dd className="font-medium">{formatDate(job.postedAt)}</dd></div>
          <div><dt className="text-muted-foreground">Closing date</dt><dd className="font-medium">{job.closingDate || 'No deadline'}</dd></div>
          <div><dt className="text-muted-foreground">Created</dt><dd className="font-medium">{formatDate(job.createdAt)}</dd></div>
          <div><dt className="text-muted-foreground">Last updated</dt><dd className="font-medium">{formatDate(job.updatedAt)}</dd></div>
        </dl>
      </div>

      {outOfScope ? (
        <div role="status" className="bg-card rounded-lg border border-border p-6 text-sm text-muted-foreground">
          You are not on this job's hiring team, so its candidates are not shown. Ask the recruiter to add you
          to the team if you should be reviewing them.
        </div>
      ) : (
      <>
      {/* Applicant counts by status */}
      <div className="bg-card rounded-lg border border-border p-6" aria-label="Applicants by status">
        <h2 className="font-semibold text-autumn-charcoal mb-4 flex items-center gap-2">
          <Users className="size-4" /> Applicants ({applications.length})
        </h2>
        <div className="flex flex-wrap gap-2">
          {APPLICATION_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(statusFilter === s ? '' : s)}
              data-status={s}
              className={`px-3 py-1.5 rounded-lg border text-sm transition-colors ${
                statusFilter === s ? 'bg-accent border-autumn-primary text-accent-foreground' : 'border-border hover:bg-muted'
              }`}
            >
              {APPLICATION_STATUS_LABELS[s]} <span className="font-semibold">{counts[s]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Description and requirements */}
        <div className="lg:col-span-2 bg-card rounded-lg border border-border p-6 space-y-6">
          <section>
            <h2 className="font-semibold text-autumn-charcoal mb-3">Job description</h2>
            {job.description ? (
              <div
                className="prose prose-sm max-w-none text-foreground"
                dangerouslySetInnerHTML={{ __html: sanitizeHtml(job.description) }}
              />
            ) : (
              <p className="text-sm text-muted-foreground">No description.</p>
            )}
          </section>
          {hasRequirements && (
            <section>
              <h2 className="font-semibold text-autumn-charcoal mb-3">Requirements</h2>
              <ul className="text-sm space-y-1 list-disc pl-5">
                {job.minYearsExperience != null && <li>At least {job.minYearsExperience} years' experience</li>}
                {job.minEducation && <li>Minimum education: {EDUCATION_LABELS[job.minEducation]}</li>}
                {(job.requiredSkillNames ?? []).length > 0 && <li>Skills: {job.requiredSkillNames!.join(', ')}</li>}
                {job.workAuthorizationRequired && <li>Work authorisation required</li>}
              </ul>
            </section>
          )}
          {job.shortlistingCriteria?.trim() && (
            <section>
              <h2 className="font-semibold text-autumn-charcoal mb-3">Shortlisting criteria</h2>
              <p className="text-sm whitespace-pre-line">{job.shortlistingCriteria}</p>
            </section>
          )}
          <JobKeywordsSection tags={job.tags} />
        </div>

        {/* Screening questions */}
        <div className="bg-card rounded-lg border border-border p-6" aria-label="Screening questions">
          <h2 className="font-semibold text-autumn-charcoal mb-3">Screening questions ({questions.length})</h2>
          {questions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No screening questions.</p>
          ) : (
            <ol className="space-y-4 text-sm">
              {questions.map((q, i) => (
                <li key={q.id || i} className="border-b border-border pb-3 last:border-0">
                  <p className="font-medium">
                    {i + 1}. {q.text}
                    {q.mandatory && <span className="text-autumn-red"> *</span>}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">{QUESTION_TYPE_LABELS[q.type] ?? q.type}</p>
                  <p className="text-xs mt-1" data-testid="question-scoring">{questionScoringText(q)}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      {/* Applicant list */}
      <div className="bg-card rounded-lg border border-border overflow-hidden">
        <div className="p-4 border-b border-border flex flex-wrap items-center gap-3">
          <h2 className="font-semibold text-autumn-charcoal mr-auto">Applicants</h2>
          {canExport && (
            <>
              <ExportStatusPicker value={exportStatuses} onChange={setExportStatuses} />
              <Button variant="outline" className="gap-2" onClick={handleExportCsv}>
                <Download className="size-4" />
                Export to CSV
              </Button>
              <Button variant="outline" className="gap-2" disabled={exportingXlsx} onClick={handleExportXlsx}>
                {exportingXlsx ? <Loader2 className="size-4 animate-spin" /> : <FileSpreadsheet className="size-4" />}
                Export to Excel
              </Button>
            </>
          )}
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ApplicationStatus | '')}
            aria-label="Filter applicants by status"
            className="px-3 py-2 border border-border rounded-lg bg-white text-sm"
          >
            <option value="">All Stages</option>
            {APPLICATION_STATUSES.map((s) => (
              <option key={s} value={s}>{APPLICATION_STATUS_LABELS[s]}</option>
            ))}
          </select>
        </div>
        <BulkStatusBar
          selected={applications.filter((a) => selectedIds.includes(a.id))}
          actions={actions}
          onDone={() => {
            setSelectedIds([]);
            load();
          }}
        >
          <Button onClick={() => setShareOpen(true)} size="sm" variant="outline" className="rounded-lg h-9 gap-2">
            <Send className="size-4" />
            Send via Autumhire
          </Button>
          {VIDEO_INTERVIEWS_ENABLED && canInviteToVideo(user?.role) && (
            <Button onClick={() => setVideoInviteOpen(true)} size="sm" variant="outline" className="rounded-lg h-9 gap-2">
              <Video className="size-4" />
              Video interview
            </Button>
          )}
        </BulkStatusBar>
        <ShareProfilesDialog
          open={shareOpen}
          onOpenChange={setShareOpen}
          applications={applications.filter((a) => selectedIds.includes(a.id))}
        />
        {VIDEO_INTERVIEWS_ENABLED && canInviteToVideo(user?.role) && (
          <InviteDialog
            open={videoInviteOpen}
            onOpenChange={(open) => {
              setVideoInviteOpen(open);
              // After the dialog's result is read: statuses may have moved to Interview.
              if (!open && videoInvited) {
                setVideoInvited(false);
                setSelectedIds([]);
                load();
              }
            }}
            applications={applications.filter((a) => selectedIds.includes(a.id))}
            onInvited={(res) => setVideoInvited(res.created.length > 0)}
          />
        )}
        <ApplicantTable
          applications={visible}
          totalCount={applications.length}
          selectedIds={selectedIds}
          onToggle={(id) => setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))}
          onToggleAll={() => setSelectedIds(selectedIds.length === visible.length ? [] : visible.map((a) => a.id))}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={toggleSort}
          onView={(app) => {
            const to = candidateDetailPath(user?.role, app.id);
            if (to) navigate(to, { state: { returnTo: here } });
          }}
          linkState={{ returnTo: here }}
          loading={loading}
          error={error}
          onRetry={load}
          showJobColumn={false}
          selectable
        />
      </div>
      </>
      )}
    </div>
  );
}
