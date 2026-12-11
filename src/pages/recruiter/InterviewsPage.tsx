import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Search, CalendarPlus, UserCheck, Video, MapPin, Clock, X, Printer, AlertTriangle } from 'lucide-react';
import { collection, getDocs } from 'firebase/firestore';
import { Button } from '../../components/ui/button';
import { CandidateNameLink } from '../../components/ats/CandidateNameLink';
import { StatusBadge } from '../../components/ats/StatusBadge';
import { confirm } from '../../components/ui/confirm-dialog';
import { printInterviewReport } from '../../lib/printInterviewReport';
import { db } from '../../lib/firebase';
import { useAuth } from '../../context/AuthContext';
import { DutyBanner } from '../../components/ats/DutyBanner';
import { SortableHeader } from '../../components/ats/SortableHeader';
import { sortRows, useTableSort, SortColumn } from '../../lib/tableSort';
import { statusLabel } from '../../lib/statusLabel';
import {
  addablePanelMembers,
  refreshedIfStillOpen,
  formatPanelAverage,
  panelAverage,
  scoresWithPanelStatus,
} from '../../lib/interviewPanel';
import {
  formatInterviewWhen,
  hiredCountByJob,
  interviewSlots,
  isSchedulableApplication,
  schedulableJobs,
  INTERVIEW_MODE_LABELS,
} from '../../lib/interviewScheduling';
import { videoInterviewsBase } from '../../lib/videoReview';
import { buildVideoReportData, type VideoReportData } from '../../lib/videoInterviewReport';
import { getVideoInterview, getVideoInterviewReview } from '../../services/videoInterviewService';
import { Application, getAllApplications } from '../../services/applicationService';
import { Job, getJobs, getJobById } from '../../services/jobService';
import { getRequisitions } from '../../services/requisitionService';
import {
  Interview,
  CandidateResponse,
  ScheduleInterviewsResult,
  scheduleInterviews,
  getInterviews,
  recordPanelScore,
  addPanelMember,
  removePanelMember,
  completeInterview,
  cancelInterview,
  recordVideoInterviewResult,
} from '../../services/interviewService';
import { Template, getTemplates } from '../../services/templateService';
import {
  canCancelInterview,
  canCompleteInterview,
  canEditPanel,
  canScheduleInterviews,
  canRecordVideoResult,
  canSeeJobCandidates,
} from '../../lib/permissions';

interface Staff {
  id: string;
  name: string;
  role: string;
}

/** Every non-candidate user, for the panel pickers. */
async function loadStaffList(): Promise<Staff[]> {
  const usersSnap = await getDocs(collection(db, 'Users'));
  return usersSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as { name?: string; email?: string; role?: string }) }))
    .filter((u) => u.role !== 'candidate')
    .map((u) => ({ id: u.id, name: u.name || u.email || u.id, role: u.role ?? '' }));
}

type SortKey = 'candidateName' | 'scheduledAt' | 'status' | 'average';

const SORT_COLUMNS: Record<SortKey, SortColumn<Interview>> = {
  candidateName: { getValue: (i) => i.candidateName, type: 'string' },
  scheduledAt: { getValue: (i) => new Date(i.scheduledAt).getTime() },
  status: { getValue: (i) => i.status, type: 'string' },
  // C12: null when unscored, which sortRows puts last in both directions.
  average: { getValue: (i) => panelAverage(i.scores).average },
};

const RESPONSE_LABELS: Record<CandidateResponse, string> = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  declined: 'Declined',
};

/** What the scheduler needs, loaded once each time it opens (C15, C16). */
interface SchedulerData {
  /** Jobs the picker offers: not Draft/Pending/Cancelled, not filled. */
  jobs: Job[];
  /** Every non-archived application, for the eligible-candidate list. */
  applications: Application[];
}

const EMPTY_FORM = {
  jobId: '',
  applicationIds: [] as string[],
  scheduledAt: '',
  stagger: false,
  durationMinutes: 60,
  mode: 'video' as Interview['mode'],
  locationOrLink: '',
  candidateInstructions: '',
  panelIds: [] as string[],
  questions: '',
};

export function InterviewsPage() {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [jobFilter, setJobFilter] = useState('all');
  const [interviews, setInterviews] = useState<Interview[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Default matches the page's previous fixed order: soonest/most-recent first.
  const { sortKey, sortDir, toggleSort } = useTableSort<SortKey>('scheduledAt', 'desc', ['candidateName', 'status']);

  // Scheduling modal state
  const [showSchedule, setShowSchedule] = useState(false);
  const [schedulerData, setSchedulerData] = useState<SchedulerData | null>(null);
  const [schedulerError, setSchedulerError] = useState<string | null>(null);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [staff, setStaff] = useState<Staff[]>([]);
  // G7/row 7.2: Interview templates could be authored but never loaded
  // anywhere — half of "upload questions and templates" was dead. One
  // picker, one fill of the questions textarea; no merge with whatever is
  // already typed, by design.
  const [interviewTemplates, setInterviewTemplates] = useState<Template[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  // Set after a bulk schedule that had per-candidate failures: the dialog
  // then shows exactly which steps did not complete, for whom.
  const [scheduleResult, setScheduleResult] = useState<ScheduleInterviewsResult | null>(null);

  // Manage modal state
  const [managing, setManaging] = useState<Interview | null>(null);
  const [myScore, setMyScore] = useState<number>(70);
  const [myComments, setMyComments] = useState('');
  const [result, setResult] = useState<'recommended' | 'not-recommended' | 'on-hold'>('recommended');
  const [resultNotes, setResultNotes] = useState('');
  // VI5.5 (M51): Record result on a completed recorded video interview. No
  // choice is preselected, so a result is never recorded by default.
  const [videoResult, setVideoResult] = useState<'' | 'recommended' | 'not-recommended' | 'on-hold'>('');
  const [videoNotes, setVideoNotes] = useState('');
  const [savingVideoResult, setSavingVideoResult] = useState(false);
  // VI5.6: a recorded interview's scorecards for the printed report, read
  // through its videoInterviewId only when this viewer may (M43).
  const [videoReport, setVideoReport] = useState<
    { id: string; state: 'loading' | 'ready' | 'denied' | 'error'; data: VideoReportData | null } | null
  >(null);

  /** Reloads the list; resolves to the fresh list, or null if it could not be loaded (the error is shown). */
  const load = async (): Promise<Interview[] | null> => {
    setLoading(true);
    setLoadError(null);
    try {
      // Shows the panel average and scores, and the result/notes: both.
      const list = await getInterviews({ scores: true, staffDetails: true });
      setInterviews(list);
      return list;
    } catch (err: unknown) {
      console.error('Failed to load interviews', err);
      setLoadError(err instanceof Error ? err.message : 'Failed to load interviews.');
      return null;
    } finally {
      setLoading(false);
    }
  };

  /** Reload, and show the fresh copy of the interview, if it is still the one open in the Manage dialog. */
  const reloadManaging = async (id: string) => {
    const list = await load();
    if (list) setManaging((open) => refreshedIfStillOpen(open, list, id));
  };

  useEffect(() => {
    void load();
  }, []);

  // H5: CandidateDetail's "Move to Interview" button lands here now instead
  // of just flipping the application status — scheduleInterviews already
  // sets status to 'interview' once scheduling actually completes, so there
  // is no separate status-only step to preserve.
  useEffect(() => {
    const preselectId = (location.state as { scheduleForApplicationId?: string } | null)
      ?.scheduleForApplicationId;
    if (!preselectId) return;
    // SEC-3 M20: only recruiters and admins schedule.
    if (!canScheduleInterviews(user?.role)) return;
    openScheduler(preselectId);
    navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openScheduler = async (preselectApplicationId?: string) => {
    setShowSchedule(true);
    setSelectedTemplateId('');
    setSchedulerData(null);
    setSchedulerError(null);
    setScheduleResult(null);
    setCandidateSearch('');
    setForm(EMPTY_FORM);
    try {
      const [allApps, jobs, requisitions, staffList, templates] = await Promise.all([
        // Archived included: an archived hire still counts towards filling a job (C16).
        getAllApplications(true),
        // Archived jobs included: archiving tidies the adverts list, it does
        // not end interviewing, and the old scheduler never hid their candidates.
        getJobs(true, user ?? undefined),
        getRequisitions(),
        loadStaffList(),
        getTemplates(),
      ]);
      const vacancies = new Map(requisitions.map((r) => [r.id, r.vacancies]));
      const offered = schedulableJobs(jobs, hiredCountByJob(allApps), vacancies);
      const applications = allApps.filter((a) => !a.archived);
      setSchedulerData({ jobs: offered, applications });
      setStaff(staffList);
      setInterviewTemplates(templates.filter((t) => t.category === 'Interview' && t.status === 'Active'));

      if (preselectApplicationId) {
        // C17: "Move to Interview" is offered on CandidateDetail at every
        // status, so the candidate may not be schedulable. Say why instead of
        // opening on an empty selection.
        const app = allApps.find((a) => a.id === preselectApplicationId);
        if (!app) {
          toast.error('That application could not be found.');
        } else if (!offered.some((j) => j.id === app.jobId)) {
          toast.error(`${app.jobTitle} is not open for scheduling (draft, pending, cancelled or already filled).`);
        } else if (!isSchedulableApplication(app)) {
          toast.error(
            `${app.candidateName} is ${app.archived ? 'archived' : statusLabel(app.status)}. Shortlist them before scheduling an interview.`
          );
          setForm({ ...EMPTY_FORM, jobId: app.jobId });
        } else {
          setForm({ ...EMPTY_FORM, jobId: app.jobId, applicationIds: [app.id] });
        }
      }
    } catch (err: unknown) {
      console.error('Failed to load the scheduler', err);
      const message = err instanceof Error ? err.message : 'Failed to load jobs and candidates.';
      setSchedulerError(message);
      toast.error(`Could not load jobs and candidates: ${message}`);
    }
  };

  /** C15/C19b: the chosen job's eligible candidates, filtered by the search box. */
  const eligibleCandidates = useMemo(() => {
    if (!schedulerData || !form.jobId) return [];
    const term = candidateSearch.trim().toLowerCase();
    return schedulerData.applications
      .filter((a) => a.jobId === form.jobId && isSchedulableApplication(a))
      .filter((a) => !term || a.candidateName.toLowerCase().includes(term) || (a.email ?? '').toLowerCase().includes(term))
      .sort((a, b) => a.candidateName.localeCompare(b.candidateName));
  }, [schedulerData, form.jobId, candidateSearch]);

  /** Selected applications in list order, so staggered times run down the list as shown. */
  const selectedApplications = useMemo(() => {
    if (!schedulerData) return [];
    const chosen = new Set(form.applicationIds);
    return schedulerData.applications
      .filter((a) => chosen.has(a.id))
      .sort((a, b) => a.candidateName.localeCompare(b.candidateName));
  }, [schedulerData, form.applicationIds]);

  const slotPreview = useMemo(() => {
    if (!form.scheduledAt || selectedApplications.length === 0) return [];
    try {
      return interviewSlots(form.scheduledAt, selectedApplications.length, form.durationMinutes, form.stagger);
    } catch {
      // A half-typed date: no preview yet; handleSchedule validates properly.
      return [];
    }
  }, [form.scheduledAt, form.durationMinutes, form.stagger, selectedApplications.length]);

  const toggleCandidate = (id: string, checked: boolean) =>
    setForm((prev) => ({
      ...prev,
      applicationIds: checked ? [...prev.applicationIds, id] : prev.applicationIds.filter((x) => x !== id),
    }));

  const handleLoadTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    const template = interviewTemplates.find((t) => t.id === templateId);
    if (!template) return;
    // One picker, one fill — replaces whatever is in the field, no merge.
    setForm((prev) => ({ ...prev, questions: template.content }));
  };

  const handleSchedule = async () => {
    if (!user) return;
    if (!form.jobId || selectedApplications.length === 0 || !form.scheduledAt || form.panelIds.length === 0) {
      toast.error('Select a job, at least one candidate, a date/time and at least one panel member.');
      return;
    }
    if (!Number.isInteger(form.durationMinutes) || form.durationMinutes < 5) {
      toast.error('Enter a duration of at least 5 whole minutes.');
      return;
    }
    let times: string[];
    try {
      times = interviewSlots(form.scheduledAt, selectedApplications.length, form.durationMinutes, form.stagger);
    } catch {
      toast.error('Enter a valid date and time.');
      return;
    }
    setSaving(true);
    try {
      const outcome = await scheduleInterviews(
        {
          slots: selectedApplications.map((application, i) => ({ application, scheduledAt: times[i] })),
          durationMinutes: form.durationMinutes,
          mode: form.mode,
          locationOrLink: form.locationOrLink,
          candidateInstructions: form.candidateInstructions,
          panel: form.panelIds.map((id) => {
            const member = staff.find((s) => s.id === id);
            return { id, name: member?.name || id, role: member?.role };
          }),
          questions: form.questions.split('\n').map((q) => q.trim()).filter(Boolean),
        },
        user
      );
      void load();
      const n = outcome.interviews.length;
      if (outcome.failures.length === 0) {
        toast.success(`Scheduled ${n} interview${n === 1 ? '' : 's'} and sent the invitations.`);
        setShowSchedule(false);
        setForm(EMPTY_FORM);
      } else {
        toast.error(`Scheduled ${n} of ${selectedApplications.length}. Some steps did not complete; see the list.`);
        setScheduleResult(outcome);
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to schedule interviews.');
    } finally {
      setSaving(false);
    }
  };

  // C11: panel edits from the Manage dialog.
  const [addMemberId, setAddMemberId] = useState('');
  const [panelBusy, setPanelBusy] = useState(false);

  const openManage = (interview: Interview) => {
    setManaging(interview);
    setAddMemberId('');
    const mine = interview.scores.find((s) => s.panelistId === user?.id);
    setMyScore(mine?.score ?? 70);
    setMyComments(mine?.comments ?? '');
    setVideoResult(interview.mode === 'async-video' ? interview.result ?? '' : '');
    setVideoNotes(interview.mode === 'async-video' ? interview.notes ?? '' : '');
    setVideoReport(null);
    if (interview.mode === 'async-video' && interview.status === 'completed') void loadVideoReport(interview);
    if (staff.length === 0) {
      loadStaffList()
        .then(setStaff)
        .catch((err: unknown) =>
          toast.error(`Could not load staff for the panel picker: ${err instanceof Error ? err.message : String(err)}`)
        );
    }
  };

  const handleAddPanelMember = async () => {
    if (!managing || !user) return;
    const member = staff.find((s) => s.id === addMemberId);
    if (!member) return;
    setPanelBusy(true);
    try {
      const outcome = await addPanelMember(managing.id, member, user);
      if (!outcome.changed) toast.info(`${member.name} is already on the panel.`);
      else if (outcome.notInvitedStatus)
        toast.success(`${member.name} added to the panel. No invitation sent: this interview is ${outcome.notInvitedStatus}.`);
      else if (outcome.invited === false) toast.error(`${member.name} was added, but the panel invitation could not be sent.`);
      else toast.success(`${member.name} added to the panel and invited.`);
      setAddMemberId('');
      await reloadManaging(managing.id);
    } catch (err: unknown) {
      toast.error(`The panel was not changed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPanelBusy(false);
    }
  };

  const handleRemovePanelMember = async (member: { id: string; name: string }) => {
    if (!managing || !user) return;
    const ok = await confirm({
      title: `Remove ${member.name} from the panel?`,
      description: "Any score they gave is kept and shows as a former panel member's. They can no longer change it.",
      confirmText: 'Remove',
      variant: 'destructive',
    });
    if (!ok) return;
    setPanelBusy(true);
    try {
      const outcome = await removePanelMember(managing.id, member, user);
      if (outcome.changed) toast.success(`${member.name} removed from the panel.`);
      await reloadManaging(managing.id);
    } catch (err: unknown) {
      toast.error(`The panel was not changed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPanelBusy(false);
    }
  };

  const [savingScore, setSavingScore] = useState(false);
  const handleSaveScore = async () => {
    if (!managing || !user) return;
    if (!Number.isFinite(myScore) || myScore < 0 || myScore > 100) {
      toast.error('Enter a score from 0 to 100.');
      return;
    }
    setSavingScore(true);
    try {
      await recordPanelScore(
        managing.id,
        {
          panelistId: user.id,
          panelistName: user.name,
          score: myScore,
          comments: myComments,
        },
        user
      );
      toast.success('Score recorded.');
      await reloadManaging(managing.id);
    } catch (err: unknown) {
      // A removed panel member, or a stale dialog, is refused by the rule (INT-3).
      toast.error(`Your score was not saved: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingScore(false);
    }
  };

  const handleComplete = async () => {
    if (!managing || !user) return;
    try {
      // I3.0: writes the parent and staff/details in one batch.
      await completeInterview(managing, result, resultNotes, user);
    } catch (err: unknown) {
      toast.error(`The interview was not completed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setManaging(null);
    void load();
  };

  const handleRecordVideoResult = async () => {
    if (!managing || !user || !videoResult) return;
    setSavingVideoResult(true);
    try {
      await recordVideoInterviewResult(managing, videoResult, videoNotes.trim(), user);
      toast.success('Result recorded.');
    } catch (err: unknown) {
      toast.error(`The result was not recorded: ${err instanceof Error ? err.message : String(err)}`);
      return;
    } finally {
      setSavingVideoResult(false);
    }
    await reloadManaging(managing.id);
  };

  const loadVideoReport = async (interview: Interview) => {
    const id = interview.videoInterviewId ?? interview.id;
    setVideoReport({ id, state: 'loading', data: null });
    // Only for the interview still open: another may have been opened meanwhile.
    const settle = (state: 'ready' | 'denied' | 'error', data: VideoReportData | null) =>
      setVideoReport((cur) => (cur && cur.id === id ? { id, state, data } : cur));
    try {
      const job = await getJobById(interview.jobId);
      if (!job || !canSeeJobCandidates(user?.role, user?.id, job)) {
        settle('denied', null);
        return;
      }
      const [iv, review] = await Promise.all([getVideoInterview(id), getVideoInterviewReview(id)]);
      settle(iv ? 'ready' : 'error', iv ? buildVideoReportData(iv, review) : null);
    } catch (err: unknown) {
      console.error('Video scorecards for the report failed to load', err);
      settle('error', null);
    }
  };

  /** VI5.6: a recorded video interview opens on its review page (the video, scorecards, compare). */
  const videoReviewPath = (interview: Interview) =>
    `${videoInterviewsBase(user?.role)}/${interview.videoInterviewId ?? interview.id}`;

  const handleCancel = async () => {
    if (!managing || !user) return;
    if (!(await confirm({ title: 'Cancel this interview?', variant: 'destructive' }))) return;
    try {
      await cancelInterview(managing.id, user);
    } catch (err: unknown) {
      toast.error(`The interview was not cancelled: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setManaging(null);
    void load();
  };

  const filteredInterviews = sortRows(
    interviews.filter((interview) => {
      const matchesSearch =
        interview.candidateName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        interview.jobTitle.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesStatus = statusFilter === 'all' || interview.status === statusFilter;
      const matchesJob = jobFilter === 'all' || interview.jobId === jobFilter;
      return matchesSearch && matchesStatus && matchesJob;
    }),
    SORT_COLUMNS,
    sortKey,
    sortDir
  );

  // C15: filter the list by job — the jobs that have interviews, by title.
  const jobOptions = Array.from(new Map(interviews.map((i) => [i.jobId, i.jobTitle])).entries()).sort((a, b) =>
    a[1].localeCompare(b[1])
  );

  return (
    <div className="p-8 max-w-7xl mx-auto space-y-6">
      {user?.role === 'hiring-manager' && (
        <DutyBanner>
          Your duty here: join scheduled interviews as a panel member, record your own score and comments,
          and submit a recommendation once the interview is complete.
        </DutyBanner>
      )}
      <div className="flex justify-between items-center bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-autumn-charcoal mb-2">Interviews</h1>
          <p className="text-gray-500">Schedule, coordinate, and track all candidate interviews and panel feedback.</p>
        </div>
        {/* SEC-3 M20 (I5): hiring managers do not schedule. */}
        {canScheduleInterviews(user?.role) && (
          <Button className="bg-autumn-primary hover:bg-autumn-dark text-white gap-2 rounded-xl" onClick={() => openScheduler()}>
            <CalendarPlus className="size-4" />
            Schedule Interview
          </Button>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap gap-4 bg-gray-50/50">
          <div className="relative flex-1 min-w-[200px] max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search candidate or job..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary transition-all"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary bg-white text-gray-700 font-medium"
          >
            <option value="all">All Statuses</option>
            <option value="scheduled">Scheduled</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>

          <select
            aria-label="Filter by job"
            value={jobFilter}
            onChange={(e) => setJobFilter(e.target.value)}
            className="px-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary bg-white text-gray-700 font-medium"
          >
            <option value="all">All Jobs</option>
            {jobOptions.map(([id, title]) => (
              <option key={id} value={id}>{title}</option>
            ))}
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50/80 border-b border-gray-100">
              <tr>
                <SortableHeader label="Candidate / Job" sortKey="candidateName" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortableHeader label="Date & Time" sortKey="scheduledAt" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Format</th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Panel</th>
                <SortableHeader label="Status" sortKey="status" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortableHeader label="Panel Average" sortKey="average" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <th className="px-6 py-4 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {loading && (
                <tr><td colSpan={7} className="px-6 py-12 text-center text-gray-500">Loading interviews…</td></tr>
              )}
              {!loading && loadError && (
                <tr><td colSpan={7} role="alert" className="px-6 py-12 text-center text-red-700">Could not load interviews: {loadError}</td></tr>
              )}
              {!loading && filteredInterviews.map((interview) => {
                const avg = panelAverage(interview.scores);
                const currentScored = interview.scores.filter((s) => interview.panelIds.includes(s.panelistId)).length;
                return (
                  <tr key={interview.id} className="hover:bg-orange-50/30 transition-colors group">
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <CandidateNameLink applicationId={interview.applicationId} name={interview.candidateName} className="font-bold text-gray-900" />
                        <span className="text-xs text-gray-500">{interview.jobTitle}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-1">
                        <span className="text-sm font-medium text-gray-800">
                          {new Date(interview.scheduledAt).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
                        </span>
                        <div className="flex items-center gap-1.5 text-xs text-gray-500">
                          <Clock className="size-3" />
                          {new Date(interview.scheduledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ({interview.durationMinutes} mins)
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-1">
                        {interview.mode === 'async-video' ? (
                          <span className="inline-flex items-center w-fit gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-autumn-blue/10 text-autumn-blue" data-testid="interview-mode">
                            <Video className="size-3" /> {INTERVIEW_MODE_LABELS['async-video']}
                          </span>
                        ) : interview.mode === 'video' ? (
                          <span className="inline-flex items-center w-fit gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-blue-50 text-blue-700">
                            <Video className="size-3" /> Video Call
                          </span>
                        ) : (
                          <span className="inline-flex items-center w-fit gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-purple-50 text-purple-700">
                            <MapPin className="size-3" /> {interview.mode === 'phone' ? 'Phone' : 'In-Person'}
                          </span>
                        )}
                        <span className="text-xs text-gray-500 truncate max-w-[150px]">{interview.locationOrLink}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2">
                        <div className="flex -space-x-2">
                          {interview.panel.slice(0, 2).map((member, i) => (
                            <div key={i} className="size-6 rounded-full bg-orange-100 border border-white text-orange-800 flex items-center justify-center text-[10px] font-bold" title={member.name}>
                              {member.name.charAt(0)}
                            </div>
                          ))}
                          {interview.panel.length > 2 && (
                            <div className="size-6 rounded-full bg-gray-100 border border-white text-gray-600 flex items-center justify-center text-[10px] font-bold">
                              +{interview.panel.length - 2}
                            </div>
                          )}
                        </div>
                        <span className="text-xs text-gray-600">{interview.panel.length} Interviewer{interview.panel.length !== 1 ? 's' : ''}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-2">
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 w-fit rounded-md text-xs font-medium border ${interview.status === 'scheduled' ? 'bg-blue-50 text-blue-700 border-blue-200' : interview.status === 'cancelled' ? 'bg-red-50 text-red-700 border-red-200' : 'bg-green-50 text-green-700 border-green-200'}`}>
                          {interview.status === 'scheduled' ? <CalendarPlus className="size-3" /> : <UserCheck className="size-3" />}
                          {interview.status.charAt(0).toUpperCase() + interview.status.slice(1)}
                        </span>
                        {interview.status === 'scheduled' && (
                          <span className="flex items-center gap-1.5 text-xs text-gray-500">
                            Candidate:
                            <StatusBadge
                              status={interview.candidateResponse}
                              label={RESPONSE_LABELS[interview.candidateResponse]}
                              title={
                                interview.candidateResponse === 'declined'
                                  ? interview.declineReason || 'No reason given'
                                  : undefined
                              }
                              size="sm"
                            />
                          </span>
                        )}
                        <span className="text-xs font-medium text-gray-500">
                          Panel scored: {currentScored}/{interview.panel.length}
                          {interview.result && <> • {interview.result}</>}
                        </span>
                      </div>
                    </td>
                    {/* C12: every submitted score, current and former panel members. */}
                    <td className="px-6 py-4 text-sm" data-testid="panel-average">
                      <span className={avg.average === null ? 'text-muted-foreground' : 'font-bold text-foreground'}>
                        {formatPanelAverage(avg)}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right">
                      {interview.mode === 'async-video' && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 border-gray-200 hover:text-autumn-primary hover:bg-orange-50 px-3 mr-2"
                          onClick={() => navigate(videoReviewPath(interview))}
                          data-testid="interview-video-review"
                        >
                          Review video
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 border-gray-200 hover:text-autumn-primary hover:bg-orange-50 px-3"
                        onClick={() => openManage(interview)}
                      >
                        Manage
                      </Button>
                    </td>
                  </tr>
                );
              })}
              {!loading && !loadError && filteredInterviews.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-gray-500">
                    <CalendarPlus className="size-12 mx-auto text-gray-300 mb-3" />
                    <p className="text-lg font-medium text-gray-900">No interviews found</p>
                    <p className="text-sm text-gray-500 mt-1">Schedule one from a shortlisted candidate.</p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Schedule Modal — C15/C16/C19b: starts from a job; C20: one or many candidates. */}
      {showSchedule && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div role="dialog" aria-label="Schedule interviews" className="bg-white rounded-2xl w-full max-w-2xl shadow-xl overflow-hidden max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <h2 className="text-xl font-bold text-gray-900">Schedule Interviews</h2>
              <button onClick={() => setShowSchedule(false)} disabled={saving} aria-label="Close" className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 disabled:opacity-40">
                <X className="size-5" />
              </button>
            </div>

            {scheduleResult ? (
              <div className="p-6 space-y-4">
                <p className="text-sm text-gray-800">
                  Scheduled {scheduleResult.interviews.length} interview{scheduleResult.interviews.length === 1 ? '' : 's'}.
                  These steps did not complete:
                </p>
                <ul className="space-y-2" aria-label="Scheduling problems">
                  {scheduleResult.failures.map((f, i) => (
                    <li key={i} className="flex gap-2 text-sm bg-red-50 border border-red-200 text-red-800 rounded-lg p-3">
                      <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                      <span><strong>{f.candidateName}:</strong> {f.message}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-gray-500">
                  Interviews that were created are in the list; fix what is listed here from each interview or the candidate's page rather than scheduling again.
                </p>
                <div className="flex justify-end">
                  <Button onClick={() => { setShowSchedule(false); setScheduleResult(null); }}>Close</Button>
                </div>
              </div>
            ) : (
            <>
            <div className="p-6 space-y-4">
              {schedulerError && (
                <p role="alert" className="text-sm bg-red-50 border border-red-200 text-red-800 rounded-lg p-3">
                  Could not load jobs and candidates: {schedulerError}
                </p>
              )}
              <div>
                <label htmlFor="schedule-job" className="block text-sm font-medium text-gray-700 mb-1">Job *</label>
                <select
                  id="schedule-job"
                  value={form.jobId}
                  disabled={!schedulerData}
                  onChange={(e) => {
                    setCandidateSearch('');
                    setForm({ ...form, jobId: e.target.value, applicationIds: [] });
                  }}
                  className="w-full p-2.5 border border-gray-200 rounded-lg outline-none"
                >
                  <option value="">{schedulerData ? 'Select a job…' : 'Loading jobs…'}</option>
                  {schedulerData?.jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.title} ({j.referenceNumber}){j.status === 'Closed' ? ' — closed to applications' : ''}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-gray-500 mt-1">Draft, pending, cancelled and filled jobs are not listed.</p>
              </div>

              {form.jobId && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="block text-sm font-medium text-gray-700">
                      Candidates * <span className="font-normal text-gray-500">(shortlisted, or already at interview for another round)</span>
                    </span>
                    {eligibleCandidates.length > 0 && (
                      <label className="flex items-center gap-1.5 text-xs text-gray-600">
                        <input
                          type="checkbox"
                          aria-label="Select all candidates"
                          checked={eligibleCandidates.every((c) => form.applicationIds.includes(c.id))}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              applicationIds: e.target.checked
                                ? Array.from(new Set([...form.applicationIds, ...eligibleCandidates.map((c) => c.id)]))
                                : form.applicationIds.filter((id) => !eligibleCandidates.some((c) => c.id === id)),
                            })
                          }
                        />
                        Select all
                      </label>
                    )}
                  </div>
                  <div className="relative mb-2">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
                    <input
                      type="text"
                      aria-label="Search candidates"
                      placeholder="Search candidates…"
                      value={candidateSearch}
                      onChange={(e) => setCandidateSearch(e.target.value)}
                      className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-lg outline-none text-sm"
                    />
                  </div>
                  <div className="border border-gray-200 rounded-lg p-3 max-h-44 overflow-y-auto space-y-1.5" aria-label="Eligible candidates">
                    {eligibleCandidates.map((c) => (
                      <label key={c.id} className="flex items-center gap-2 text-sm text-gray-700">
                        <input
                          type="checkbox"
                          checked={form.applicationIds.includes(c.id)}
                          onChange={(e) => toggleCandidate(c.id, e.target.checked)}
                        />
                        <span className="flex-1">{c.candidateName}</span>
                        <StatusBadge status={c.status} size="sm" />
                      </label>
                    ))}
                    {eligibleCandidates.length === 0 && (
                      <p className="text-xs text-gray-500">
                        {candidateSearch ? 'No candidate matches the search.' : 'No shortlisted candidates for this job yet.'}
                      </p>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mt-1">{form.applicationIds.length} selected</p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="schedule-at" className="block text-sm font-medium text-gray-700 mb-1">
                    {selectedApplications.length > 1 && form.stagger ? 'First start time *' : 'Date & Time *'}
                  </label>
                  <input
                    id="schedule-at"
                    type="datetime-local"
                    value={form.scheduledAt}
                    onChange={(e) => setForm({ ...form, scheduledAt: e.target.value })}
                    className="w-full p-2.5 border border-gray-200 rounded-lg outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="schedule-duration" className="block text-sm font-medium text-gray-700 mb-1">Duration (mins)</label>
                  <input
                    id="schedule-duration"
                    type="number"
                    min={5}
                    value={form.durationMinutes}
                    onChange={(e) => setForm({ ...form, durationMinutes: Number(e.target.value) })}
                    className="w-full p-2.5 border border-gray-200 rounded-lg outline-none"
                  />
                </div>
              </div>
              {selectedApplications.length > 1 && (
                <div className="bg-gray-50 border border-gray-100 rounded-lg p-3 space-y-2">
                  <label className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={form.stagger}
                      onChange={(e) => setForm({ ...form, stagger: e.target.checked })}
                    />
                    Stagger start times by the duration (otherwise everyone shares one slot)
                  </label>
                  {slotPreview.length > 0 && (
                    <ul className="text-xs text-gray-600 space-y-0.5" aria-label="Start times">
                      {selectedApplications.map((a, i) => (
                        <li key={a.id}>{a.candidateName}: {formatInterviewWhen(slotPreview[i])}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="schedule-mode" className="block text-sm font-medium text-gray-700 mb-1">Mode</label>
                  <select
                    id="schedule-mode"
                    value={form.mode}
                    onChange={(e) => setForm({ ...form, mode: e.target.value as Interview['mode'] })}
                    className="w-full p-2.5 border border-gray-200 rounded-lg outline-none"
                  >
                    <option value="video">Video</option>
                    <option value="in-person">In person</option>
                    <option value="phone">Phone</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="schedule-location" className="block text-sm font-medium text-gray-700 mb-1">Location / Link</label>
                  <input
                    id="schedule-location"
                    type="text"
                    value={form.locationOrLink}
                    onChange={(e) => setForm({ ...form, locationOrLink: e.target.value })}
                    className="w-full p-2.5 border border-gray-200 rounded-lg outline-none"
                    placeholder="Room A / meet.google.com/…"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="schedule-instructions" className="block text-sm font-medium text-gray-700 mb-1">Candidate instructions (optional)</label>
                <textarea
                  id="schedule-instructions"
                  value={form.candidateInstructions}
                  onChange={(e) => setForm({ ...form, candidateInstructions: e.target.value })}
                  className="w-full p-2.5 border border-gray-200 rounded-lg outline-none"
                  rows={2}
                  placeholder="Bring a photo ID, arrive 10 minutes early, ask for reception on the 3rd floor…"
                />
                <p className="text-xs text-gray-500 mt-1">Shown to the candidate on their dashboard and in the notification — not internal notes.</p>
              </div>
              <div>
                <span className="block text-sm font-medium text-gray-700 mb-1">Panel members *</span>
                <div className="border border-gray-200 rounded-lg p-3 max-h-36 overflow-y-auto space-y-1.5" aria-label="Panel members">
                  {staff.map((s) => (
                    <label key={s.id} className="flex items-center gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={form.panelIds.includes(s.id)}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            panelIds: e.target.checked
                              ? [...form.panelIds, s.id]
                              : form.panelIds.filter((id) => id !== s.id),
                          })
                        }
                      />
                      {s.name}
                    </label>
                  ))}
                  {staff.length === 0 && <p className="text-xs text-gray-400">Loading staff…</p>}
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="schedule-questions" className="block text-sm font-medium text-gray-700">Interview questions (one per line)</label>
                  {interviewTemplates.length > 0 && (
                    <select
                      aria-label="Load questions from template"
                      value={selectedTemplateId}
                      onChange={(e) => handleLoadTemplate(e.target.value)}
                      className="text-xs px-2 py-1 border border-gray-200 rounded-lg outline-none bg-gray-50 text-gray-600"
                    >
                      <option value="">Load from template…</option>
                      {interviewTemplates.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                  )}
                </div>
                <textarea
                  id="schedule-questions"
                  value={form.questions}
                  onChange={(e) => setForm({ ...form, questions: e.target.value })}
                  className="w-full h-24 p-2.5 border border-gray-200 rounded-lg outline-none resize-none"
                  placeholder={'Tell us about yourself\nDescribe a challenging project…'}
                />
              </div>
            </div>
            <div className="p-4 border-t border-gray-100 flex justify-end gap-3 bg-gray-50/50">
              {/* Not while saving: closing mid-save would hide the per-candidate failure list it ends with. */}
              <Button variant="outline" disabled={saving} onClick={() => setShowSchedule(false)}>Cancel</Button>
              <Button className="bg-autumn-primary hover:bg-autumn-dark text-white" disabled={saving || !schedulerData} onClick={handleSchedule}>
                {saving
                  ? 'Scheduling…'
                  : `Schedule & Notify${form.applicationIds.length > 1 ? ` (${form.applicationIds.length})` : ''}`}
              </Button>
            </div>
            </>
            )}
          </div>
        </div>
      )}


      {/* Manage Modal */}
      {managing && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg shadow-xl overflow-hidden max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <div>
                <h2 className="text-xl font-bold text-gray-900">{managing.candidateName}</h2>
                <p className="text-sm text-gray-500">{managing.jobTitle} • {new Date(managing.scheduledAt).toLocaleString()}</p>
              </div>
              <button onClick={() => setManaging(null)} aria-label="Close" className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100">
                <X className="size-5" />
              </button>
            </div>
            <div className="p-6 space-y-5">
              {managing.questions.length > 0 && (
                <div>
                  <h3 className="text-sm font-bold text-gray-900 mb-2">Interview Questions</h3>
                  <ul className="list-disc pl-5 text-sm text-gray-600 space-y-1">
                    {managing.questions.map((q, i) => <li key={i}>{q}</li>)}
                  </ul>
                </div>
              )}

              {/* C11: the panel can be changed at any stage; scores are kept. */}
              <div>
                <h3 className="text-sm font-bold text-foreground mb-2">Panel</h3>
                <ul className="space-y-1 mb-2" aria-label="Panel members on this interview">
                  {managing.panel.map((m) => (
                    <li key={m.id} className="flex items-center justify-between text-sm text-foreground">
                      <span>{m.name}</span>
                      {canEditPanel(user?.role) && managing.mode !== 'async-video' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-destructive hover:bg-destructive/10"
                          aria-label={`Remove ${m.name} from the panel`}
                          disabled={panelBusy}
                          onClick={() => handleRemovePanelMember(m)}
                        >
                          Remove
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                {/* SEC-3 M21 (I5): recruiters and admins edit panels; HMs ask them. */}
                {managing.mode === 'async-video' ? (
                  <p className="text-xs text-muted-foreground mt-1">
                    A recorded video interview's panel is whoever submits a scorecard on its review page.
                  </p>
                ) : canEditPanel(user?.role) ? (
                <>
                <div className="flex gap-2">
                  <select
                    aria-label="Add a panel member"
                    value={addMemberId}
                    onChange={(e) => setAddMemberId(e.target.value)}
                    className="flex-1 p-2 border border-border rounded-lg outline-none text-sm bg-card"
                  >
                    <option value="">{staff.length ? 'Add a panel member…' : 'Loading staff…'}</option>
                    {addablePanelMembers(staff, managing, user?.id).map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                  <Button size="sm" variant="outline" disabled={!addMemberId || panelBusy} onClick={handleAddPanelMember}>
                    Add to panel
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Removing someone keeps their score; it shows as a former panel member's. You cannot add yourself;
                  ask a colleague to.
                </p>
                </>
                ) : (
                  <p className="text-xs text-muted-foreground mt-1">
                    To change the panel, ask the recruiter.
                  </p>
                )}
              </div>

              <div>
                <h3 className="text-sm font-bold text-gray-900 mb-2">Panel Scores</h3>
                {managing.scores.length === 0 && <p className="text-sm text-gray-500 mb-2">No scores recorded yet.</p>}
                <div className="space-y-2 mb-3" aria-label="Panel scores">
                  {scoresWithPanelStatus(managing).map((s) => (
                    <div key={s.panelistId} className="bg-gray-50 border border-gray-100 rounded-lg p-3 text-sm">
                      <div className="flex justify-between">
                        <span className="font-medium">
                          {s.panelistName}
                          {s.former && (
                            <span className="ml-2 px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-xs font-normal">
                              Former panel member
                            </span>
                          )}
                        </span>
                        <span className="font-bold">{s.score}/100</span>
                      </div>
                      {s.comments && <p className="text-gray-600 text-xs mt-1">{s.comments}</p>}
                    </div>
                  ))}
                </div>
                {managing.status === 'scheduled' && user && !managing.panelIds.includes(user.id) && (
                  <p className="text-xs text-muted-foreground">Only members of this interview's panel can score it.</p>
                )}
                {managing.status === 'scheduled' && user && managing.panelIds.includes(user.id) && (
                  <div className="bg-orange-50/50 border border-orange-100 rounded-lg p-4 space-y-3">
                    <h4 className="text-sm font-semibold text-gray-800">My score</h4>
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={myScore}
                        onChange={(e) => setMyScore(Number(e.target.value))}
                        className="w-20 p-2 border border-gray-200 rounded-lg text-center font-bold outline-none"
                      />
                      <span className="text-sm text-gray-500">/ 100</span>
                    </div>
                    <textarea
                      value={myComments}
                      onChange={(e) => setMyComments(e.target.value)}
                      className="w-full h-20 p-2.5 border border-gray-200 rounded-lg outline-none resize-none text-sm"
                      placeholder="Detailed comments…"
                    />
                    <Button size="sm" disabled={savingScore} onClick={handleSaveScore}>
                      {savingScore ? 'Saving…' : 'Save my score'}
                    </Button>
                  </div>
                )}
              </div>

              {/* SEC-3 M22/M23 (I5): an HM completes only on the panel and never cancels. */}
              {managing.status === 'scheduled' && !canCompleteInterview(user?.role, user?.id, managing) && (
                <p className="border-t border-gray-100 pt-4 text-xs text-muted-foreground">
                  Only members of this interview's panel can complete it.
                </p>
              )}
              {managing.status === 'scheduled' && canCompleteInterview(user?.role, user?.id, managing) && (
                <div className="border-t border-gray-100 pt-4 space-y-3">
                  <h3 className="text-sm font-bold text-gray-900">Complete Interview</h3>
                  <select
                    value={result}
                    onChange={(e) => setResult(e.target.value as any)}
                    className="w-full p-2.5 border border-gray-200 rounded-lg outline-none"
                  >
                    <option value="recommended">Recommended</option>
                    <option value="not-recommended">Not recommended</option>
                    <option value="on-hold">On hold</option>
                  </select>
                  <textarea
                    value={resultNotes}
                    onChange={(e) => setResultNotes(e.target.value)}
                    className="w-full h-20 p-2.5 border border-gray-200 rounded-lg outline-none resize-none text-sm"
                    placeholder="Summary / report notes…"
                  />
                  <div className="flex gap-3">
                    <Button className="flex-1 bg-green-600 hover:bg-green-700 text-white" onClick={handleComplete}>
                      Mark Completed
                    </Button>
                    {canCancelInterview(user?.role) && (
                      <Button variant="outline" className="text-red-600 border-red-200 hover:bg-red-50" onClick={handleCancel}>
                        Cancel Interview
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {managing.status === 'completed' && (
                <div className="border-t border-gray-100 pt-4">
                  <div className="flex items-center justify-between mb-1">
                    <h3 className="text-sm font-bold text-gray-900">Interview Report</h3>
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-2"
                      disabled={videoReport?.state === 'loading'}
                      onClick={() => {
                        if (!printInterviewReport(managing, videoReport?.state === 'ready' ? videoReport.data : null)) {
                          toast.error('Please allow pop-ups to open the printable report.');
                        }
                      }}
                    >
                      <Printer className="size-4" /> Export / Print Report
                    </Button>
                  </div>
                  <p className="text-sm text-gray-600">Result: <span className="font-medium">{managing.result ?? '—'}</span></p>
                  {managing.notes && <p className="text-sm text-gray-600 mt-1 whitespace-pre-line">{managing.notes}</p>}
                  {videoReport?.state === 'error' && (
                    <p className="text-xs text-autumn-red mt-1" role="alert">
                      The video scorecards could not be loaded; the report prints without them.
                    </p>
                  )}
                  {videoReport?.state === 'denied' && (
                    <p className="text-xs text-muted-foreground mt-1">
                      The video scorecards are shown to this job's hiring team only; the report prints without them.
                    </p>
                  )}
                  {managing.mode === 'async-video' && (
                    <Button
                      variant="link"
                      className="px-0 text-autumn-primary"
                      onClick={() => navigate(videoReviewPath(managing))}
                    >
                      Open the video review page
                    </Button>
                  )}
                </div>
              )}
              {/* VI5.5 (M51): recruiters, admins and HMs on the panel record the verdict on a recorded video interview. */}
              {canRecordVideoResult(user?.role, user?.id, managing) && (
                <div className="border-t border-gray-100 pt-4 space-y-3" data-testid="record-video-result">
                  <h3 className="text-sm font-bold text-gray-900">{managing.result ? 'Change result' : 'Record result'}</h3>
                  <select
                    aria-label="Result"
                    value={videoResult}
                    onChange={(e) => setVideoResult(e.target.value as typeof videoResult)}
                    className="w-full p-2.5 border border-gray-200 rounded-lg outline-none"
                  >
                    <option value="">Choose a result…</option>
                    <option value="recommended">Recommended</option>
                    <option value="on-hold">On hold</option>
                    <option value="not-recommended">Not recommended</option>
                  </select>
                  <textarea
                    aria-label="Result notes"
                    maxLength={5000}
                    value={videoNotes}
                    onChange={(e) => setVideoNotes(e.target.value)}
                    className="w-full h-20 p-2.5 border border-gray-200 rounded-lg outline-none resize-none text-sm"
                    placeholder="Summary / report notes…"
                  />
                  <Button
                    className="bg-autumn-primary text-white hover:bg-autumn-dark"
                    disabled={!videoResult || savingVideoResult}
                    onClick={handleRecordVideoResult}
                  >
                    {savingVideoResult ? 'Saving…' : 'Record result'}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
