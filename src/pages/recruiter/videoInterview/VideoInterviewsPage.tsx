import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertTriangle, Bell, Columns3, Eye, Video, X } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Checkbox } from '../../../components/ui/checkbox';
import { Skeleton } from '../../../components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../../components/ui/table';
import { confirm } from '../../../components/ui/confirm-dialog';
import { StatusBadge } from '../../../components/ats/StatusBadge';
import { useAuth } from '../../../context/AuthContext';
import { canCancelVideoInvite, canRemindVideoInvite } from '../../../lib/permissions';
import { VI_LIMITS } from '../../../lib/videoInterviewPolicy';
import { VIDEO_STATUS_LABELS, relativeDeadline, videoInterviewsBase, partialLabel } from '../../../lib/videoReview';
import { getJobsInScope } from '../../../services/jobService';
import {
  VIDEO_INTERVIEW_OPEN_STATUSES,
  VIDEO_INTERVIEW_STATUSES,
  cancelVideoInvite,
  listVideoInterviews,
  listVideoInterviewsForJob,
  listVideoKits,
  sendVideoReminders,
  type VideoInterview,
  type VideoInterviewStatus,
  type VideoKit,
  type VideoReminderSkipReason,
} from '../../../services/videoInterviewService';

const ALL = '__all__';

const REMINDER_SKIP: Record<VideoReminderSkipReason, string> = {
  'not-found': 'not found',
  'not-open': 'no longer open',
  'limit-reached': `already reminded ${VI_LIMITS.remindersMax} times`,
  'email-failed': 'email could not be sent',
};

function isOpen(status: VideoInterviewStatus): boolean {
  return VIDEO_INTERVIEW_OPEN_STATUSES.includes(status);
}

function formatDate(d: Date | null): string {
  return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

function VideoInterviewsPageBody() {
  const { user } = useAuth();
  const role = user?.role;
  const base = videoInterviewsBase(role);
  const canRemind = canRemindVideoInvite(role);
  const canCancel = canCancelVideoInvite(role);

  const [rows, setRows] = useState<VideoInterview[]>([]);
  const [kits, setKits] = useState<VideoKit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [now, setNow] = useState(() => new Date());
  // 06 E4: the countdown keeps moving while the tracker stays open (as the
  // candidate's dashboard card does), so a deadline that passes shows "passed".
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const [jobFilter, setJobFilter] = useState(ALL);
  const [statusFilter, setStatusFilter] = useState(ALL);
  const [kitFilter, setKitFilter] = useState(ALL);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(false);
    try {
      let list: VideoInterview[];
      if (user.role === 'hiring-manager') {
        // Every HM query is constrained by jobId == (M43 refuses anything else).
        const jobs = await getJobsInScope(user.id);
        const perJob = await Promise.all(jobs.map((j) => listVideoInterviewsForJob(j.id)));
        list = perJob.flat();
      } else {
        list = await listVideoInterviews();
      }
      list.sort((a, b) => (b.invitedAt?.toMillis() ?? 0) - (a.invitedAt?.toMillis() ?? 0));
      setRows(list);
      setNow(new Date());
      setSelected(new Set());
      // The kit names are a nicety: a failure here must not hide the table.
      listVideoKits({ includeArchived: true })
        .then(setKits)
        .catch((err) => console.error('Video kits failed to load', err));
    } catch (err) {
      console.error('VideoInterviewsPage load failed', err);
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void load();
  }, [load]);

  const kitTitle = useCallback(
    (kitId: string) => kits.find((k) => k.id === kitId)?.title ?? 'Kit',
    [kits]
  );

  const jobOptions = useMemo(() => {
    const m = new Map<string, string>();
    rows.forEach((r) => m.set(r.jobId, r.jobTitle));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  const kitOptions = useMemo(() => {
    const ids = [...new Set(rows.map((r) => r.kitId))];
    return ids.map((id) => [id, kitTitle(id)] as const).sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows, kitTitle]);

  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (jobFilter === ALL || r.jobId === jobFilter) &&
          (statusFilter === ALL || r.status === statusFilter) &&
          (kitFilter === ALL || r.kitId === kitFilter)
      ),
    [rows, jobFilter, statusFilter, kitFilter]
  );

  const compareJobs = useMemo(() => {
    const m = new Map<string, { title: string; n: number }>();
    rows.forEach((r) => {
      if (r.status !== 'submitted') return;
      const cur = m.get(r.jobId) ?? { title: r.jobTitle, n: 0 };
      cur.n += 1;
      m.set(r.jobId, cur);
    });
    return [...m.entries()].filter(([, v]) => v.n >= 2);
  }, [rows]);

  // Bulk actions apply to rows the current filter shows, never to a row the
  // filter has since hidden: drop hidden ids whenever the filtered set changes.
  useEffect(() => {
    const shown = new Set(filtered.map((r) => r.id));
    setSelected((prev) => {
      const kept = [...prev].filter((rowId) => shown.has(rowId));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [filtered]);

  const selectable = filtered.filter((r) => isOpen(r.status));
  const allSelected = selectable.length > 0 && selectable.every((r) => selected.has(r.id));

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const remind = async (ids: string[]) => {
    if (ids.length === 0 || busy) return;
    setBusy(true);
    try {
      const res = await sendVideoReminders({ interviewIds: ids });
      const reasons = new Map<VideoReminderSkipReason, number>();
      res.skipped.forEach((s) => reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1));
      const skipText = [...reasons.entries()].map(([r, n]) => `${n} ${REMINDER_SKIP[r]}`).join(', ');
      if (res.sent.length > 0) {
        toast.success(
          `Reminder sent to ${res.sent.length}.${res.skipped.length ? ` Skipped ${res.skipped.length}: ${skipText}.` : ''}`
        );
      } else {
        toast.error(`No reminders were sent. Skipped ${res.skipped.length}: ${skipText}.`);
      }
      await load();
    } catch (err) {
      console.error('Send reminders failed', err);
      toast.error('The reminders could not be sent.');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (r: VideoInterview) => {
    const ok = await confirm({
      title: `Cancel the video interview for ${r.candidateName}?`,
      description: 'Their link stops working. Anything they have already recorded is kept.',
      confirmText: 'Cancel invite',
      cancelText: 'Keep it',
      variant: 'destructive',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await cancelVideoInvite({ interviewId: r.id });
      toast.success('Invite cancelled.');
      await load();
    } catch (err) {
      console.error('Cancel invite failed', err);
      toast.error(err instanceof Error && err.message ? err.message : 'The invite could not be cancelled.');
    } finally {
      setBusy(false);
    }
  };

  const filtersActive = jobFilter !== ALL || statusFilter !== ALL || kitFilter !== ALL;

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between pr-14 gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-autumn-charcoal">Video interviews</h1>
          <p className="text-muted-foreground mt-1">Track invites, remind candidates and open recordings to review.</p>
        </div>
        {canRemind && selected.size > 0 && (
          <Button
            className="bg-autumn-primary text-white hover:bg-autumn-dark"
            disabled={busy}
            onClick={() => void remind([...selected])}
            data-testid="vi-bulk-remind"
          >
            <Bell className="size-4 mr-2" />
            Send reminder ({selected.size})
          </Button>
        )}
      </div>

      {!loading && !error && compareJobs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="vi-compare-links">
          <span className="text-muted-foreground">Compare answers:</span>
          {compareJobs.map(([jobId, v]) => (
            <Link
              key={jobId}
              to={`${base}/compare?job=${encodeURIComponent(jobId)}`}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Columns3 className="size-4" />
              {v.title} ({v.n})
            </Link>
          ))}
        </div>
      )}

      <div className="bg-card rounded-lg border border-border p-4 flex flex-wrap items-center gap-3">
        <Select value={jobFilter} onValueChange={setJobFilter}>
          <SelectTrigger className="w-56" aria-label="Filter by job">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All jobs</SelectItem>
            {jobOptions.map(([id, title]) => (
              <SelectItem key={id} value={id}>
                {title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-44" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All statuses</SelectItem>
            {VIDEO_INTERVIEW_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {VIDEO_STATUS_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={kitFilter} onValueChange={setKitFilter}>
          <SelectTrigger className="w-48" aria-label="Filter by kit">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All kits</SelectItem>
            {kitOptions.map(([id, title]) => (
              <SelectItem key={id} value={id}>
                {title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filtersActive && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setJobFilter(ALL);
              setStatusFilter(ALL);
              setKitFilter(ALL);
            }}
          >
            <X className="size-4 mr-1" />
            Clear filters
          </Button>
        )}
        {canRemind && (
          <p className="text-xs text-muted-foreground ml-auto">
            Each invite can be reminded up to {VI_LIMITS.remindersMax} times.
          </p>
        )}
      </div>

      <div className="bg-card rounded-lg border border-border overflow-hidden">
        {loading ? (
          <div className="p-4 space-y-3" data-testid="vi-tracker-loading">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : error ? (
          <div className="p-12 text-center space-y-3" data-testid="vi-tracker-error">
            <AlertTriangle className="size-8 mx-auto text-autumn-red" />
            <p className="text-muted-foreground">The video interviews could not be loaded.</p>
            <Button variant="outline" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center space-y-3" data-testid="vi-tracker-empty">
            <Video className="size-8 mx-auto text-muted-foreground" />
            <p className="text-muted-foreground">
              {rows.length === 0
                ? 'No video interviews yet. Invite candidates from Applications or from the job page.'
                : 'No video interviews match these filters.'}
            </p>
            {filtersActive && (
              <Button
                variant="outline"
                onClick={() => {
                  setJobFilter(ALL);
                  setStatusFilter(ALL);
                  setKitFilter(ALL);
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {canRemind && (
                  <TableHead className="w-10">
                    <Checkbox
                      checked={allSelected}
                      disabled={selectable.length === 0}
                      onCheckedChange={(v) => setSelected(v === true ? new Set(selectable.map((r) => r.id)) : new Set())}
                      aria-label="Select all open invites"
                    />
                  </TableHead>
                )}
                <TableHead>Candidate</TableHead>
                <TableHead>Job</TableHead>
                <TableHead>Kit</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Invited</TableHead>
                <TableHead>Deadline</TableHead>
                <TableHead>Progress</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((r) => {
                const expires = r.expiresAt?.toDate() ?? null;
                const open = isOpen(r.status);
                const total = r.kitSnapshot.length;
                return (
                  <TableRow key={r.id} data-testid="vi-tracker-row">
                    {canRemind && (
                      <TableCell>
                        <Checkbox
                          checked={selected.has(r.id)}
                          disabled={!open}
                          onCheckedChange={(v) => toggle(r.id, v === true)}
                          aria-label={`Select ${r.candidateName}`}
                        />
                      </TableCell>
                    )}
                    <TableCell className="font-medium text-autumn-charcoal">{r.candidateName}</TableCell>
                    <TableCell>{r.jobTitle}</TableCell>
                    <TableCell className="text-muted-foreground">{kitTitle(r.kitId)}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge status={r.status} size="sm" label={VIDEO_STATUS_LABELS[r.status]} />
                        {partialLabel(r) && (
                          <span data-testid="vi-partial-badge">
                            <StatusBadge status="partial" size="sm" label={partialLabel(r) ?? ''} />
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(r.invitedAt?.toDate() ?? null)}</TableCell>
                    <TableCell>
                      {expires && (
                        <span title={expires.toLocaleString('en-GB')}>
                          {open ? relativeDeadline(expires, now) : formatDate(expires)}
                        </span>
                      )}
                    </TableCell>
                    <TableCell data-testid="vi-progress">
                      {r.answers.length} of {total}
                      {open && r.remindersSent > 0 && (
                        <span className="block text-xs text-muted-foreground">
                          Reminded {r.remindersSent} of {VI_LIMITS.remindersMax}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button asChild variant="ghost" size="sm">
                          <Link to={`${base}/${r.id}`} aria-label={`Review ${r.candidateName}`}>
                            <Eye className="size-4 mr-1" />
                            Review
                          </Link>
                        </Button>
                        {canRemind && open && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy || r.remindersSent >= VI_LIMITS.remindersMax}
                            title={
                              r.remindersSent >= VI_LIMITS.remindersMax
                                ? `Already reminded ${VI_LIMITS.remindersMax} times`
                                : undefined
                            }
                            onClick={() => void remind([r.id])}
                          >
                            <Bell className="size-4 mr-1" />
                            Remind
                          </Button>
                        )}
                        {canCancel && r.status !== 'submitted' && r.status !== 'cancelled' && r.status !== 'expired' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            className="text-muted-foreground hover:text-autumn-red"
                            onClick={() => void cancel(r)}
                          >
                            <X className="size-4 mr-1" />
                            Cancel
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}

/**
 * Page padding as on the neighbouring staff pages (p-8 max-w-7xl mx-auto).
 * The header row also keeps pr-14 clear: DashboardLayout floats the
 * notification bell over the top-right corner (absolute, z-40), and a
 * control there could not be clicked.
 */
export function VideoInterviewsPage() {
  return (
    <div className="p-8 max-w-7xl mx-auto">
      <VideoInterviewsPageBody />
    </div>
  );
}
