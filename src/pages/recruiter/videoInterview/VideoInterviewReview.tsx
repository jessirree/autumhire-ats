import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeft, Check, EyeOff, HelpCircle, ShieldAlert } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '../../../components/ui/avatar';
import { Button } from '../../../components/ui/button';
import { Skeleton } from '../../../components/ui/skeleton';
import { Switch } from '../../../components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../../components/ui/tooltip';
import { StatusBadge } from '../../../components/ats/StatusBadge';
import { useAuth } from '../../../context/AuthContext';
import { canPlayVideo, canScoreVideo } from '../../../lib/permissions';
import {
  VIDEO_STATUS_LABELS,
  blindCandidate,
  notAnsweredIds,
  overallFromPerQuestion,
  partialLabel,
  videoInterviewsBase,
  visiblePanelScores,
} from '../../../lib/videoReview';
import { getApplicationById, type Application } from '../../../services/applicationService';
import { getJobById, type Job } from '../../../services/jobService';
import {
  getVideoInterview,
  getVideoInterviewReview,
  getVideoPlaybackUrl,
  submitVideoScore,
  type VideoInterview,
  type VideoInterviewReview as ReviewDoc,
  type VideoRecommendation,
} from '../../../services/videoInterviewService';
import { PanelScores, QuestionScore, ScorecardFooter } from './Scorecard';
import { IntegrityBadges, VideoPlayer, readStoredRate, storeRate, type MediaState, type PlaybackRate } from './VideoPlayer';
import { useBlindMode } from './useBlindMode';

interface CachedUrl {
  url: string;
  audioOnly: boolean;
  /** ms epoch, with a safety margin off the server's 900 s. */
  expiresAtMs: number;
}

type LoadState = 'loading' | 'error' | 'denied' | 'notfound' | 'ready';

function errCode(err: unknown): string {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : '';
}

function isPermissionDenied(err: unknown): boolean {
  return errCode(err).includes('permission-denied');
}

function mmss(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
}

const SHORTCUTS: [string, string][] = [
  ['Space or K', 'Play or pause'],
  ['J / L', 'Back / forward 5 seconds'],
  ['1 to 5', 'Score this question'],
  ['N', 'Next question'],
  ['B', 'Blind mode on or off'],
];

function VideoInterviewReviewBody() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const role = user?.role;
  const base = videoInterviewsBase(role);
  const { blind, setBlind, toggleBlind } = useBlindMode();

  const [state, setState] = useState<LoadState>('loading');
  const [iv, setIv] = useState<VideoInterview | null>(null);
  const [review, setReview] = useState<ReviewDoc | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [app, setApp] = useState<Application | null>(null);

  const [qi, setQi] = useState(0);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [recommendation, setRecommendation] = useState<VideoRecommendation | null>(null);
  const [notes, setNotes] = useState('');
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [saving, setSaving] = useState(false);

  const [rate, setRateState] = useState<PlaybackRate>(readStoredRate);
  const [media, setMedia] = useState<MediaState>({ kind: 'idle' });
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const cache = useRef(new Map<string, CachedUrl>());
  const retried = useRef(new Set<string>());
  const wantedQuestion = useRef<string | null>(null);
  const playWhenLoaded = useRef(false);

  const load = useCallback(async () => {
    if (!id || !user) return;
    setState('loading');
    cache.current.clear();
    retried.current.clear();
    try {
      const doc = await getVideoInterview(id);
      if (!doc) {
        setState('notfound');
        return;
      }
      const jobDoc = await getJobById(doc.jobId);
      // No playback call is made until the scope check passes. getJobById
      // returns null both for a missing job and for a refused read; only an HM
      // can be refused (staff read every job), so for recruiters and admins a
      // null job is a load error, not "not on the hiring team".
      if (!jobDoc && user.role !== 'hiring-manager') {
        console.error('Review: job not found', doc.jobId);
        setState('error');
        return;
      }
      if (!jobDoc || !canPlayVideo(user.role, user.id, jobDoc)) {
        setState('denied');
        return;
      }
      const [rev, application] = await Promise.all([
        getVideoInterviewReview(id),
        getApplicationById(doc.applicationId).catch((err) => {
          console.error('Review: application not readable', err);
          return null;
        }),
      ]);
      const own = rev?.scores.find((s) => s.panelistId === user.id);
      setScores(own ? Object.fromEntries(own.perQuestion.map((p) => [p.questionId, p.score])) : {});
      setComments(own ? Object.fromEntries(own.perQuestion.map((p) => [p.questionId, p.comments])) : {});
      // AC-20 (D-draft): a draft saved before the reviewer chose carries the
      // 'on-hold' placeholder; show it unchosen, so it can never be submitted
      // without someone picking it.
      setRecommendation(own && own.recommendationChosen !== false ? own.recommendation : null);
      setNotes(own?.comments ?? '');
      setIv(doc);
      setJob(jobDoc);
      setReview(rev);
      setApp(application);
      setQi(0);
      setState('ready');
    } catch (err) {
      console.error('Review load failed', err);
      setState(isPermissionDenied(err) ? 'denied' : 'error');
    }
  }, [id, user]);

  useEffect(() => {
    void load();
  }, [load]);

  const questions = useMemo(() => (iv ? [...iv.kitSnapshot].sort((a, b) => a.order - b.order) : []), [iv]);
  const question = questions[qi];
  const answer = iv && question ? iv.answers.find((a) => a.questionId === question.id) : undefined;
  // AC-19: questions the candidate used every attempt on. Nothing to play or score.
  const notAnswered = useMemo(() => (iv ? notAnsweredIds(iv) : new Set<string>()), [iv]);
  const partial = iv ? partialLabel(iv) : null;
  const questionNotAnswered = !!question && notAnswered.has(question.id);

  const canScore = !!user && !!job && canScoreVideo(user.role, user.id, job);
  const submitted = iv?.status === 'submitted';
  const scoreDisabled = !canScore || !submitted;
  const disabledReason = !submitted
    ? `This video interview is ${iv ? VIDEO_STATUS_LABELS[iv.status].toLowerCase() : 'not ready'}, so it can't be scored yet.`
    : !canScore
      ? 'You can watch this interview but not score it.'
      : undefined;

  const ownEntry = review?.scores.find((s) => s.panelistId === user?.id);
  const panel = useMemo(() => (user && review ? visiblePanelScores(review.scores, user.id) : []), [review, user]);

  const candidate = useMemo(
    () =>
      blindCandidate(
        {
          interviewId: iv?.id ?? '',
          name: iv?.candidateName ?? '',
          email: iv?.candidateEmail,
          dateOfBirth: app?.dateOfBirth,
          gender: app?.gender,
          nationality: app?.nationality,
        },
        blind
      ),
    [iv, app, blind]
  );

  // The browser tab title must not leak the name while blind.
  useEffect(() => {
    if (!iv) return;
    const prev = document.title;
    document.title = `Video interview: ${candidate.name}`;
    return () => {
      document.title = prev;
    };
  }, [iv, candidate.name]);

  // ── Playback ──────────────────────────────────────────────────────

  const loadMedia = useCallback(
    async (questionId: string, force = false) => {
      if (!iv) return;
      wantedQuestion.current = questionId;
      if (!iv.answers.some((a) => a.questionId === questionId)) {
        setMedia({ kind: notAnsweredIds(iv).has(questionId) ? 'not-answered' : 'missing' });
        return;
      }
      const hit = cache.current.get(questionId);
      if (!force && hit && hit.expiresAtMs > Date.now()) {
        setMedia({ kind: 'ready', url: hit.url, audioOnly: hit.audioOnly });
        return;
      }
      setMedia({ kind: 'loading' });
      try {
        const res = await getVideoPlaybackUrl({ interviewId: iv.id, questionId });
        cache.current.set(questionId, {
          url: res.url,
          audioOnly: res.audioOnly,
          expiresAtMs: Date.now() + Math.max(0, res.expiresInSec - 60) * 1000,
        });
        if (wantedQuestion.current === questionId) setMedia({ kind: 'ready', url: res.url, audioOnly: res.audioOnly });
      } catch (err) {
        console.error('Playback URL failed', err);
        if (wantedQuestion.current !== questionId) return;
        setMedia(errMessage(err).includes('changed after submission') ? { kind: 'changed' } : { kind: 'error' });
      }
    },
    [iv]
  );

  useEffect(() => {
    if (state === 'ready' && question) void loadMedia(question.id);
  }, [state, question, loadMedia]);

  const applyRate = useCallback((r: number) => {
    const el = mediaRef.current;
    if (!el) return;
    el.defaultPlaybackRate = r;
    el.playbackRate = r;
  }, []);

  useEffect(() => {
    applyRate(rate);
  }, [rate, media, applyRate]);

  const onLoaded = useCallback(() => {
    // A new source resets the element's speed, so the page's speed is applied on every load.
    applyRate(rate);
    if (playWhenLoaded.current) {
      playWhenLoaded.current = false;
      void mediaRef.current?.play().catch(() => undefined);
    }
  }, [applyRate, rate]);

  const onMediaError = useCallback(() => {
    if (!question) return;
    // The signed URL may have expired mid-session: refetch once per question, then show Retry.
    if (!retried.current.has(question.id)) {
      retried.current.add(question.id);
      cache.current.delete(question.id);
      void loadMedia(question.id, true);
    } else {
      setMedia({ kind: 'error' });
    }
  }, [question, loadMedia]);

  const setRate = useCallback((r: PlaybackRate) => {
    setRateState(r);
    storeRate(r);
  }, []);

  const togglePlay = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
  }, []);

  const seek = useCallback((delta: number) => {
    const el = mediaRef.current;
    if (!el) return;
    const max = Number.isFinite(el.duration) ? el.duration : Number.POSITIVE_INFINITY;
    el.currentTime = Math.min(max, Math.max(0, el.currentTime + delta));
  }, []);

  // ── Navigation and scoring ────────────────────────────────────────

  const goTo = useCallback(
    (index: number, play: boolean) => {
      if (index < 0 || index >= questions.length) return;
      playWhenLoaded.current = play;
      setQi(index);
    },
    [questions.length]
  );

  const scoreQuestion = useCallback(
    (n: number) => {
      // The 1-5 shortcuts too: a question marked not answered is never scored.
      if (scoreDisabled || !question || notAnswered.has(question.id)) return;
      setScores((prev) => ({ ...prev, [question.id]: n }));
      // Keep the keyboard free for Space and the shortcuts after a click.
      if (document.activeElement instanceof HTMLElement && document.activeElement.tagName === 'BUTTON') {
        document.activeElement.blur();
      }
      if (autoAdvance && qi < questions.length - 1) goTo(qi + 1, true);
    },
    [scoreDisabled, question, notAnswered, autoAdvance, qi, questions.length, goTo]
  );

  // Keyboard shortcuts. The handler reads the latest closures through a ref, so the listener is attached once.
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
    const key = e.key.toLowerCase();
    const onButtonLike =
      e.target instanceof HTMLElement && e.target.closest('button, a, [role="switch"], [role="checkbox"]') !== null;
    if (e.key === ' ') {
      // On a focused control, Space belongs to the control.
      if (onButtonLike) return;
      e.preventDefault();
      togglePlay();
    } else if (key === 'k') {
      togglePlay();
    } else if (key === 'j') {
      seek(-5);
    } else if (key === 'l') {
      seek(5);
    } else if (key >= '1' && key <= '5') {
      scoreQuestion(Number(key));
    } else if (key === 'n') {
      goTo(qi + 1, true);
    } else if (key === 'b') {
      toggleBlind();
    }
  };
  useEffect(() => {
    if (state !== 'ready') return;
    const handler = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [state]);

  // A question marked not answered has nothing to score: it is left out of the count and the roll-up.
  const scorable = questions.filter((q) => !notAnswered.has(q.id));
  const scoredValues = scorable.flatMap((q) => (scores[q.id] !== undefined ? [scores[q.id]] : []));
  const overall = overallFromPerQuestion(scoredValues);
  const allScored = scorable.length > 0 && scoredValues.length === scorable.length;
  const canSubmit = allScored && recommendation !== null;

  const save = async (submit: boolean) => {
    if (!iv || !user) return;
    setSaving(true);
    try {
      // viSubmitScore audits on the server (logAudit for scorecards).
      await submitVideoScore({
        interviewId: iv.id,
        perQuestion: scorable.flatMap((q) =>
          scores[q.id] !== undefined ? [{ questionId: q.id, score: scores[q.id], comments: comments[q.id] ?? '' }] : []
        ),
        overall,
        // The contract requires a value; recommendationChosen says whether it is the reviewer's (AC-20).
        recommendation: recommendation ?? 'on-hold',
        recommendationChosen: recommendation !== null,
        comments: notes,
        submit,
      });
    } catch (err) {
      console.error('Submit score failed', err);
      toast.error(errMessage(err) || 'The scorecard could not be saved.');
      setSaving(false);
      return;
    }
    toast.success(submit ? 'Scorecard submitted.' : 'Draft saved.');
    // Reload staff/review so the panel appears once this scorecard is
    // submitted. The save already succeeded, so a failed reload must not say
    // "could not be saved".
    try {
      setReview(await getVideoInterviewReview(iv.id));
    } catch (err) {
      console.error('Review reload after save failed', err);
      toast.error('Saved, but the panel could not be refreshed. Reload the page to see it.');
    } finally {
      setSaving(false);
    }
  };

  // ── Render ────────────────────────────────────────────────────────

  if (state === 'loading') {
    return (
      <div className="space-y-4" data-testid="vi-review-loading">
        <Skeleton className="h-8 w-72" />
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_26rem] gap-6">
          <Skeleton className="aspect-video w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      </div>
    );
  }

  if (state === 'denied') {
    return (
      <div className="bg-card rounded-lg border border-border p-12 text-center space-y-3" data-testid="vi-review-denied">
        <ShieldAlert className="size-8 mx-auto text-muted-foreground" />
        <p className="text-autumn-charcoal font-medium">You do not have access to this video interview.</p>
        <p className="text-muted-foreground text-sm">It belongs to a job you are not on the hiring team for.</p>
        <Button asChild variant="outline">
          <Link to={base}>Back to video interviews</Link>
        </Button>
      </div>
    );
  }

  if (state === 'notfound') {
    return (
      <div className="bg-card rounded-lg border border-border p-12 text-center space-y-3" data-testid="vi-review-notfound">
        <AlertTriangle className="size-8 mx-auto text-muted-foreground" />
        <p className="text-muted-foreground">This video interview was not found.</p>
        <Button asChild variant="outline">
          <Link to={base}>Back to video interviews</Link>
        </Button>
      </div>
    );
  }

  if (state === 'error' || !iv || !job) {
    return (
      <div className="bg-card rounded-lg border border-border p-12 text-center space-y-3" data-testid="vi-review-error">
        <AlertTriangle className="size-8 mx-auto text-autumn-red" />
        <p className="text-muted-foreground">This video interview could not be loaded.</p>
        <Button variant="outline" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between pr-14 gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Button asChild variant="ghost" size="sm">
              <Link to={base} aria-label="Back to video interviews">
                <ArrowLeft className="size-4" />
              </Link>
            </Button>
            <Avatar className="size-10">
              {candidate.photoUrl && <AvatarImage src={candidate.photoUrl} alt="" />}
              <AvatarFallback>{candidate.initials}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <h1 className="text-xl font-semibold text-autumn-charcoal truncate" data-testid="vi-candidate-name">
                {candidate.name}
              </h1>
              <p className="text-sm text-muted-foreground truncate">{iv.jobTitle}</p>
            </div>
            <StatusBadge status={iv.status} size="sm" label={VIDEO_STATUS_LABELS[iv.status]} />
            {partial && (
              <span data-testid="vi-partial-badge">
                <StatusBadge status="partial" size="sm" label={partial} />
              </span>
            )}
          </div>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-sm text-autumn-charcoal">
              <EyeOff className="size-4 text-muted-foreground" />
              Blind review
              <Switch checked={blind} onCheckedChange={setBlind} data-testid="vi-blind-toggle" aria-label="Blind review" />
            </label>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-testid="vi-shortcuts"
                  aria-label="Keyboard shortcuts"
                  className="rounded-full p-1 text-muted-foreground hover:text-autumn-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <HelpCircle className="size-5" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="end" className="p-3">
                <p className="font-medium mb-1">Keyboard shortcuts</p>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
                  {SHORTCUTS.map(([k, d]) => (
                    <div key={k} className="contents">
                      <dt className="font-mono">{k}</dt>
                      <dd>{d}</dd>
                    </div>
                  ))}
                </dl>
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        {blind && (
          <div
            role="status"
            data-testid="vi-blind-banner"
            className="flex items-center gap-2 rounded-md border border-autumn-blue/30 bg-autumn-blue/10 px-3 py-2 text-sm text-autumn-charcoal"
          >
            <EyeOff className="size-4 text-autumn-blue shrink-0" />
            Blind review is on: name, photo, age, gender and nationality are hidden.
          </div>
        )}

        <div className="flex flex-wrap gap-x-6 gap-y-1 rounded-lg border border-border bg-card px-4 py-2 text-sm" data-testid="vi-candidate-panel">
          {candidate.age !== undefined && (
            <span>
              <span className="text-muted-foreground">Age </span>
              <span data-testid="vi-candidate-age">{candidate.age}</span>
            </span>
          )}
          {candidate.gender && (
            <span>
              <span className="text-muted-foreground">Gender </span>
              <span data-testid="vi-candidate-gender">{candidate.gender}</span>
            </span>
          )}
          {candidate.nationality && (
            <span>
              <span className="text-muted-foreground">Nationality </span>
              <span data-testid="vi-candidate-nationality">{candidate.nationality}</span>
            </span>
          )}
          {candidate.email && <span className="text-muted-foreground">{candidate.email}</span>}
          {blind && <span className="text-muted-foreground">Identifying details are hidden.</span>}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_26rem] gap-6 items-start">
          {/* Left: the player */}
          <div className="space-y-4 min-w-0">
            <VideoPlayer
              mediaRef={mediaRef}
              media={media}
              rate={rate}
              onRateChange={setRate}
              onMediaError={onMediaError}
              onLoaded={onLoaded}
              onRetry={() => {
                if (question) {
                  retried.current.delete(question.id);
                  void loadMedia(question.id, true);
                }
              }}
            />
            <IntegrityBadges answer={answer} attemptsAllowed={question?.attemptsAllowed ?? 1} />

            <ul className="bg-card rounded-lg border border-border divide-y divide-border overflow-hidden" data-testid="vi-question-list">
              {questions.map((q, i) => {
                const a = iv.answers.find((x) => x.questionId === q.id);
                const scored = scores[q.id] !== undefined;
                return (
                  <li key={q.id}>
                    <button
                      type="button"
                      onClick={() => goTo(i, false)}
                      aria-current={i === qi}
                      data-testid="vi-question-item"
                      className={`w-full flex items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        i === qi ? 'bg-accent' : ''
                      }`}
                    >
                      <span className="w-6 text-muted-foreground">{i + 1}</span>
                      <span className="flex-1 truncate text-autumn-charcoal">{q.text}</span>
                      <span className="text-muted-foreground tabular-nums" data-testid={notAnswered.has(q.id) ? 'vi-question-not-answered' : undefined}>
                        {a ? mmss(a.durationSec) : notAnswered.has(q.id) ? 'Not answered' : 'no recording'}
                      </span>
                      <span className="w-5 flex justify-center" aria-label={scored ? 'Scored' : 'Not scored'}>
                        {scored && <Check className="size-4 text-autumn-green" />}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Right: the scorecard */}
          <div className="space-y-4 min-w-0">
            {question && (
              <QuestionScore
                question={question}
                index={qi}
                total={questions.length}
                rubric={review?.rubrics?.[question.id]}
                score={scores[question.id]}
                comment={comments[question.id] ?? ''}
                onScore={scoreQuestion}
                onComment={(text) => setComments((prev) => ({ ...prev, [question.id]: text }))}
                autoAdvance={autoAdvance}
                onAutoAdvance={setAutoAdvance}
                disabled={scoreDisabled || questionNotAnswered}
                disabledReason={
                  questionNotAnswered
                    ? 'Not answered: the candidate used every attempt on this question, so there is nothing to score.'
                    : disabledReason
                }
              />
            )}
            {user && panel.length > 0 && <PanelScores entries={panel} questions={questions} ownId={user.id} />}
          </div>
        </div>

        <ScorecardFooter
          overall={overall}
          scoredCount={scoredValues.length}
          total={scorable.length}
          recommendation={recommendation}
          onRecommendation={setRecommendation}
          notes={notes}
          onNotes={setNotes}
          disabled={scoreDisabled}
          saving={saving}
          alreadySubmitted={ownEntry?.submitted === true}
          canSubmit={canSubmit}
          onSaveDraft={() => void save(false)}
          onSubmit={() => void save(true)}
        />
      </div>
    </TooltipProvider>
  );
}

/**
 * Page padding as on the neighbouring staff pages (p-8 max-w-7xl mx-auto).
 * The header row also keeps pr-14 clear: DashboardLayout floats the
 * notification bell over the top-right corner (absolute, z-40), and a
 * control there could not be clicked.
 */
export function VideoInterviewReview() {
  return (
    <div className="p-8 max-w-7xl mx-auto">
      <VideoInterviewReviewBody />
    </div>
  );
}
