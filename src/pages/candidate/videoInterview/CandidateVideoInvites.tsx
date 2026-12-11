// VI5.4 (05-ui-spec §2.6): the candidate dashboard's video interview cards.
// One card per open invite (job title, deadline with a live countdown,
// status, "Send me my link again") and one line per submitted interview. The
// dashboard never has the raw token (only its hash is stored, and the
// candidate's read of their own invite is all the rules allow, M43), so
// there is no link to /vi here: the link only ever arrives by email, and
// viResendMyLink (M50, at most 3 per invite) emails a fresh one.
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Calendar, Clock, Mail, Video } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { StatusBadge } from '../../../components/ats/StatusBadge';
import { VI_LIMITS } from '../../../lib/videoInterviewPolicy';
import { partialLabel, relativeDeadline } from '../../../lib/videoReview';
import {
  VIDEO_INTERVIEW_OPEN_STATUSES,
  listMyVideoInterviews,
  resendMyVideoLink,
  type VideoInterview,
} from '../../../services/videoInterviewService';

const CANDIDATE_STATUS_LABELS: Record<string, string> = {
  invited: 'Not started',
  opened: 'Opened',
  'in-progress': 'In progress',
  submitted: 'Submitted',
};

function toDate(ts: { toDate?: () => Date } | null | undefined): Date | null {
  return ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
}

function formatDeadline(d: Date): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

/** The callable's message (HttpsError), else a plain sentence. */
function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'The link could not be sent. Please try again.';
}

export function CandidateVideoInvites({ candidateId }: { candidateId: string }) {
  const [invites, setInvites] = useState<VideoInterview[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [remainingById, setRemainingById] = useState<Record<string, number>>({});
  const [errorById, setErrorById] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    setLoadError(false);
    listMyVideoInterviews(candidateId)
      .then(setInvites)
      .catch((err) => {
        console.error('CandidateVideoInvites: load failed', err);
        setLoadError(true);
      });
  }, [candidateId]);

  useEffect(load, [load]);

  // The countdown moves on its own; a minute is the finest step it shows.
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const open = invites.filter((iv) => (VIDEO_INTERVIEW_OPEN_STATUSES as readonly string[]).includes(iv.status));
  const submitted = invites.filter((iv) => iv.status === 'submitted');

  if (loadError) {
    return (
      <div className="mb-8 bg-card rounded-lg border border-border p-6" data-testid="vi-dashboard-error">
        <p className="text-sm text-autumn-charcoal">Your video interviews could not be loaded.</p>
        <Button size="sm" variant="outline" className="mt-3" onClick={load}>
          Try again
        </Button>
      </div>
    );
  }
  if (open.length === 0 && submitted.length === 0) return null;

  const resend = async (iv: VideoInterview) => {
    setSendingId(iv.id);
    setErrorById((prev) => ({ ...prev, [iv.id]: '' }));
    try {
      const res = await resendMyVideoLink({ interviewId: iv.id });
      setRemainingById((prev) => ({ ...prev, [iv.id]: res.resendsRemaining }));
      toast.success('We have emailed you a new link. Any earlier link no longer works.');
    } catch (err) {
      const message = errorMessage(err);
      console.error('CandidateVideoInvites: resend failed', err);
      setErrorById((prev) => ({ ...prev, [iv.id]: message }));
      toast.error(message);
    } finally {
      setSendingId(null);
    }
  };

  return (
    <div className="mb-8 space-y-4" data-testid="vi-dashboard">
      {open.map((iv) => {
        const deadline = toDate(iv.expiresAt);
        const passed = !!deadline && deadline.getTime() <= now.getTime();
        const remaining = remainingById[iv.id] ?? Math.max(0, VI_LIMITS.resendsMax - (iv.resendsUsed || 0));
        return (
          <div key={iv.id} className="bg-card rounded-lg border border-border p-6" data-testid={`vi-dashboard-card-${iv.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
              <h3 className="text-lg font-semibold text-autumn-charcoal flex items-center gap-2">
                <Video className="size-5 text-autumn-primary" />
                Video interview: {iv.jobTitle}
              </h3>
              <StatusBadge status={iv.status} label={CANDIDATE_STATUS_LABELS[iv.status] ?? iv.status} />
            </div>
            {deadline && (
              <div className="flex flex-wrap gap-5 text-sm text-autumn-charcoal mb-3">
                <span className="flex items-center gap-1.5">
                  <Calendar className="size-4" />
                  Closes {formatDeadline(deadline)}
                </span>
                <span className="flex items-center gap-1.5" data-testid="vi-dashboard-countdown">
                  <Clock className="size-4" />
                  {passed ? 'The deadline has passed' : `Closes ${relativeDeadline(deadline, now)}`}
                </span>
              </div>
            )}
            <p className="text-sm text-muted-foreground">
              Your personal link to record your answers was sent by email. If you can't find it, we can send you a new one.
              The new link replaces any earlier one.
            </p>
            <div className="mt-4 pt-4 border-t border-border flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                className="bg-autumn-primary text-white hover:bg-autumn-dark gap-2"
                disabled={sendingId === iv.id || remaining <= 0 || passed}
                onClick={() => resend(iv)}
              >
                <Mail className="size-4" />
                {sendingId === iv.id ? 'Sending…' : 'Send me my link again'}
              </Button>
              <span className="text-sm text-muted-foreground" data-testid="vi-dashboard-resends">
                {remaining > 0
                  ? `${remaining} of ${VI_LIMITS.resendsMax} resends left`
                  : 'No resends left. Please contact the recruiter.'}
              </span>
              {errorById[iv.id] && (
                <p className="w-full text-sm text-autumn-red" role="alert">
                  {errorById[iv.id]}
                </p>
              )}
            </div>
          </div>
        );
      })}
      {submitted.map((iv) => (
        <div
          key={iv.id}
          className="bg-card rounded-lg border border-border px-6 py-4 flex flex-wrap items-center justify-between gap-3"
          data-testid={`vi-dashboard-card-${iv.id}`}
        >
          <p className="text-sm font-medium text-autumn-charcoal flex items-center gap-2">
            <Video className="size-4 text-autumn-primary" />
            Video interview: {iv.jobTitle}
          </p>
          <StatusBadge
            status="submitted"
            label={partialLabel(iv) ? 'Submitted (not every question was recorded)' : 'Submitted'}
          />
        </div>
      ))}
    </div>
  );
}
