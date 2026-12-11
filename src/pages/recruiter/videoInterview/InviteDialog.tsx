import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Mail } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Checkbox } from '../../../components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { Skeleton } from '../../../components/ui/skeleton';
import { Textarea } from '../../../components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { useAuth } from '../../../context/AuthContext';
import { canInviteToVideo } from '../../../lib/permissions';
import { VI_LIMITS, isVideoInviteEligible } from '../../../lib/videoInterviewPolicy';
import { deadlineDays, deadlineFrom, type DeadlineChoice } from '../../../lib/videoReview';
import type { ApplicationStatus } from '../../../services/applicationService';
import {
  createVideoInterviewInvites,
  listVideoKits,
  type CreateVideoInvitesResponse,
  type VideoInviteSkipReason,
  type VideoKit,
} from '../../../services/videoInterviewService';

export interface InviteCandidate {
  id: string;
  candidateName: string;
  jobTitle: string;
  status: ApplicationStatus;
  archived?: boolean;
}

interface InviteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applications: InviteCandidate[];
  onInvited?: (res: CreateVideoInvitesResponse) => void;
}

const SKIP_REASONS: Record<VideoInviteSkipReason, string> = {
  'not-found': 'Application not found',
  'not-eligible': 'Not at a stage that can be invited',
  'already-invited': 'Already has an open video interview for this job',
  'no-email': 'No email address on file',
  'email-failed': 'The email could not be sent, so no invite was created',
};

const COMPANY = 'Autumhire';

// Matches the function's invite email (functions/videoInterviewsLogic.js buildCandidateEmail, kind 'invite').
function formatDeadline(d: Date): string {
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(d);
  return `${when} (Nairobi time)`;
}

export function InviteDialog({ open, onOpenChange, applications, onInvited }: InviteDialogProps) {
  const { user } = useAuth();
  const canSend = canInviteToVideo(user?.role);

  const [kits, setKits] = useState<VideoKit[]>([]);
  const [loadingKits, setLoadingKits] = useState(false);
  const [kitsError, setKitsError] = useState(false);
  const [kitId, setKitId] = useState('');
  const [choice, setChoice] = useState<DeadlineChoice>('7');
  const [customDays, setCustomDays] = useState<string>('');
  const [extendedTime, setExtendedTime] = useState(false);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<CreateVideoInvitesResponse | null>(null);

  const loadKits = useCallback(async () => {
    setLoadingKits(true);
    setKitsError(false);
    try {
      setKits(await listVideoKits());
    } catch (err) {
      console.error('InviteDialog: kits failed to load', err);
      setKitsError(true);
    } finally {
      setLoadingKits(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    void loadKits();
  }, [open, loadKits]);

  const { eligible, ineligible } = useMemo(() => {
    const e: InviteCandidate[] = [];
    const i: InviteCandidate[] = [];
    for (const a of applications) (isVideoInviteEligible(a) ? e : i).push(a);
    return { eligible: e, ineligible: i };
  }, [applications]);

  const kit = kits.find((k) => k.id === kitId);
  const days = deadlineDays(choice, customDays.trim() === '' ? null : Number(customDays));
  const deadline = days === null ? null : deadlineFrom(new Date(), days);
  const trimmed = message.trim();
  const jobTitles = [...new Set(eligible.map((a) => a.jobTitle))];
  const previewJob = jobTitles.length === 1 ? jobTitles[0] : '[the job title]';

  const nameOf = (applicationId: string): string =>
    applications.find((a) => a.id === applicationId)?.candidateName ?? 'Candidate';

  const canClick =
    canSend && !sending && !!kit && days !== null && eligible.length > 0 && message.length <= VI_LIMITS.messageMax;

  const send = async () => {
    if (!kit || days === null) return;
    setSending(true);
    try {
      // The function writes one AuditLog entry per invite (logAudit for invites).
      const res = await createVideoInterviewInvites({
        kitId: kit.id,
        applicationIds: eligible.map((a) => a.id),
        expiresInDays: days,
        extendedTime,
        ...(trimmed ? { message: trimmed } : {}),
      });
      // 06 E3: every selected candidate is accounted for. Those filtered out
      // here were never sent, so the server's skipped list does not name them.
      setResult({
        created: res.created,
        skipped: [...res.skipped, ...ineligible.map((a) => ({ applicationId: a.id, reason: 'not-eligible' as const }))],
      });
      if (res.created.length > 0) toast.success(`${res.created.length} video ${res.created.length === 1 ? 'invite' : 'invites'} sent.`);
      else toast.error('No invites were sent. See the reasons below.');
      onInvited?.(res);
    } catch (err) {
      console.error('InviteDialog: send failed', err);
      toast.error(err instanceof Error && err.message ? err.message : 'The invites could not be sent.');
    } finally {
      setSending(false);
    }
  };

  const close = (next: boolean) => {
    if (sending) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto" data-testid="vi-invite-dialog">
        <DialogHeader>
          <DialogTitle>Invite to a video interview</DialogTitle>
          <DialogDescription>
            {applications.length} {applications.length === 1 ? 'candidate' : 'candidates'} selected. Each gets a personal
            link by email.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-4" data-testid="vi-invite-result">
            <div>
              <h3 className="flex items-center gap-2 font-medium text-autumn-green">
                <CheckCircle2 className="size-4" />
                Invited ({result.created.length})
              </h3>
              {result.created.length > 0 && (
                <ul className="mt-1 text-sm text-autumn-charcoal space-y-0.5">
                  {result.created.map((c) => (
                    <li key={c.interviewId}>{nameOf(c.applicationId)}</li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="flex items-center gap-2 font-medium text-autumn-charcoal">
                <AlertTriangle className="size-4 text-autumn-yellow" />
                Skipped ({result.skipped.length})
              </h3>
              {result.skipped.length > 0 && (
                <ul className="mt-1 text-sm space-y-0.5">
                  {result.skipped.map((s) => (
                    <li key={s.applicationId}>
                      <span className="text-autumn-charcoal">{nameOf(s.applicationId)}</span>
                      <span className="text-muted-foreground">: {SKIP_REASONS[s.reason]}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <DialogFooter>
              <Button className="bg-autumn-primary text-white hover:bg-autumn-dark" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-5">
            {ineligible.length > 0 && (
              <div
                className="rounded-md border border-border bg-muted p-3 text-sm text-muted-foreground"
                data-testid="vi-invite-ineligible"
              >
                <p className="font-medium text-autumn-charcoal">
                  {ineligible.length} will be skipped: not at a stage that can be invited
                </p>
                <p>{ineligible.map((a) => a.candidateName).join(', ')}</p>
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="vi-kit">Kit</Label>
              {loadingKits ? (
                <Skeleton className="h-9 w-full" />
              ) : kitsError ? (
                <div className="flex items-center gap-3 text-sm text-muted-foreground">
                  The kits could not be loaded.
                  <Button variant="outline" size="sm" onClick={() => void loadKits()}>
                    Retry
                  </Button>
                </div>
              ) : kits.length === 0 ? (
                <p className="text-sm text-muted-foreground">There are no active kits. Create one in the kit builder first.</p>
              ) : (
                <Select value={kitId} onValueChange={setKitId}>
                  <SelectTrigger id="vi-kit" className="w-full" data-testid="vi-invite-kit">
                    <SelectValue placeholder="Choose a kit" />
                  </SelectTrigger>
                  <SelectContent>
                    {kits.map((k) => (
                      <SelectItem key={k.id} value={k.id}>
                        {k.title} ({k.questions.length} {k.questions.length === 1 ? 'question' : 'questions'})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label htmlFor="vi-deadline">Deadline</Label>
                <Select value={choice} onValueChange={(v) => setChoice(v as DeadlineChoice)}>
                  <SelectTrigger id="vi-deadline" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="3">3 days</SelectItem>
                    <SelectItem value="7">7 days</SelectItem>
                    <SelectItem value="14">14 days</SelectItem>
                    <SelectItem value="custom">Custom</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {choice === 'custom' && (
                <div className="space-y-1">
                  <Label htmlFor="vi-custom-days">Days (1 to 30)</Label>
                  <Input
                    id="vi-custom-days"
                    type="number"
                    min={1}
                    max={30}
                    value={customDays}
                    onChange={(e) => setCustomDays(e.target.value)}
                    aria-invalid={days === null}
                  />
                  {days === null && <p className="text-xs text-autumn-red">Use a whole number from 1 to 30.</p>}
                </div>
              )}
            </div>

            <label className="flex items-start gap-3 text-sm">
              <Checkbox
                checked={extendedTime}
                onCheckedChange={(v) => setExtendedTime(v === true)}
                className="mt-0.5"
                data-testid="vi-invite-extended"
              />
              <span>
                <span className="font-medium text-autumn-charcoal block">Extended time</span>
                <span className="text-muted-foreground">
                  Gives 1.5 times the thinking and answer time, for candidates who need an accommodation.
                </span>
              </span>
            </label>

            <div className="space-y-1">
              <Label htmlFor="vi-message">Message to include (optional)</Label>
              <Textarea
                id="vi-message"
                rows={3}
                value={message}
                maxLength={VI_LIMITS.messageMax}
                onChange={(e) => setMessage(e.target.value)}
              />
              <p className="text-xs text-muted-foreground text-right">
                {message.length} / {VI_LIMITS.messageMax}
              </p>
            </div>

            <div className="rounded-md border border-border bg-muted p-4 text-sm space-y-2" data-testid="vi-invite-preview">
              <p className="flex items-center gap-2 font-medium text-autumn-charcoal">
                <Mail className="size-4" />
                Email preview
              </p>
              <p className="text-muted-foreground">Subject: Video interview: {previewJob}</p>
              {kit && (
                <p className="text-muted-foreground">
                  Kit: {kit.questions.length} {kit.questions.length === 1 ? 'question' : 'questions'}
                </p>
              )}
              <div className="space-y-2 text-autumn-charcoal">
                <p>Hello [first name],</p>
                <p>
                  {COMPANY} invites you to record a short video interview for {previewJob}. You answer a few questions on
                  camera, in your own time, on a phone or a computer.
                </p>
                <p>Please finish by {deadline ? formatDeadline(deadline) : '[choose a deadline]'}.</p>
                <p>Start here: [your personal link]</p>
                <p className="text-muted-foreground">This link is personal to you. Do not share it.</p>
                {trimmed && <p className="whitespace-pre-wrap">A note from the hiring team: {trimmed}</p>}
                <p>{COMPANY}</p>
              </div>
              <p className="text-xs text-muted-foreground">The link goes only to the candidate. Staff never see it.</p>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => close(false)} disabled={sending}>
                Cancel
              </Button>
              {canSend && (
                <Button
                  className="bg-autumn-primary text-white hover:bg-autumn-dark"
                  disabled={!canClick}
                  onClick={() => void send()}
                  data-testid="vi-invite-send"
                >
                  {sending ? 'Sending...' : `Send ${eligible.length} ${eligible.length === 1 ? 'invite' : 'invites'}`}
                </Button>
              )}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
