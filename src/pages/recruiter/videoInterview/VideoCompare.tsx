import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertTriangle, EyeOff, Play, Shuffle, ShieldAlert, Square, Video } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Skeleton } from '../../../components/ui/skeleton';
import { Switch } from '../../../components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../../components/ui/tooltip';
import { useAuth } from '../../../context/AuthContext';
import { canPlayVideo } from '../../../lib/permissions';
import { RESTART_TIP, answerRestarts, blindCandidate, compareSort, notAnsweredIds, restartLabel, videoInterviewsBase, type CompareSortMode } from '../../../lib/videoReview';
import { getJobById, getJobs, getJobsInScope, type Job } from '../../../services/jobService';
import {
  getVideoInterviewReview,
  getVideoPlaybackUrl,
  listVideoInterviewsForJob,
  type VideoInterview,
  type VideoInterviewReview,
} from '../../../services/videoInterviewService';
import { readStoredRate } from './VideoPlayer';
import { useBlindMode } from './useBlindMode';

type CardMedia =
  | { kind: 'loading' }
  | { kind: 'ready'; url: string; audioOnly: boolean; expiresAtMs: number }
  | { kind: 'changed' }
  | { kind: 'error' };

interface Card {
  id: string;
  iv: VideoInterview;
  durationSec: number;
  /** VER-1: restarts before this answer was saved (0 for answers saved before VER-1). */
  restarts: number;
  score: number | null;
  submittedAtMs: number;
}

type LoadState = 'loading' | 'error' | 'denied' | 'ready';

function mmss(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : '';
}

function isDenied(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && String((err as { code: unknown }).code).includes('permission-denied');
}

function VideoCompareBody() {
  const { user } = useAuth();
  const role = user?.role;
  const base = videoInterviewsBase(role);
  const [params, setParams] = useSearchParams();
  const jobId = params.get('job');
  const questionParam = params.get('question');
  const { blind, setBlind } = useBlindMode();

  // Job picker (no job in the URL).
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsState, setJobsState] = useState<'loading' | 'error' | 'ready'>('loading');

  const [state, setState] = useState<LoadState>('loading');
  const [job, setJob] = useState<Job | null>(null);
  const [invites, setInvites] = useState<VideoInterview[]>([]);
  const [reviews, setReviews] = useState<Record<string, VideoInterviewReview | null>>({});

  const [mode, setMode] = useState<CompareSortMode>('submitted');
  const [seed, setSeed] = useState(() => Date.now() % 2147483647);
  const [media, setMedia] = useState<Record<string, CardMedia>>({});
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [sequencing, setSequencing] = useState(false);

  const elements = useRef(new Map<string, HTMLMediaElement>());
  const wantPlay = useRef<string | null>(null);
  const sequenceOn = useRef(false);
  const orderRef = useRef<string[]>([]);
  // 06 E11: a failed answer must not end play-all. Set each render; a ref so
  // request() (defined before it) can move the sequence on from its catch.
  const advanceRef = useRef<(id: string) => void>(() => undefined);
  const rate = useRef(readStoredRate());

  // ── Loading ───────────────────────────────────────────────────────

  const loadJobs = useCallback(async () => {
    if (!user) return;
    setJobsState('loading');
    try {
      setJobs(user.role === 'hiring-manager' ? await getJobsInScope(user.id) : await getJobs());
      setJobsState('ready');
    } catch (err) {
      console.error('Compare: jobs failed to load', err);
      setJobsState('error');
    }
  }, [user]);

  const loadJob = useCallback(async () => {
    if (!user || !jobId) return;
    setState('loading');
    setMedia({});
    setPlayingId(null);
    try {
      const jobDoc = await getJobById(jobId);
      if (!jobDoc || !canPlayVideo(user.role, user.id, jobDoc)) {
        setState('denied');
        return;
      }
      // Always constrained by jobId == (M43).
      const list = (await listVideoInterviewsForJob(jobId, 'submitted')).filter((i) => i.answers.length > 0);
      const revs = await Promise.all(
        list.map((i) =>
          getVideoInterviewReview(i.id).catch((err) => {
            console.error('Compare: review unreadable', err);
            return null;
          })
        )
      );
      setReviews(Object.fromEntries(list.map((i, n) => [i.id, revs[n]])));
      setJob(jobDoc);
      setInvites(list);
      setState('ready');
    } catch (err) {
      console.error('Compare load failed', err);
      setState(isDenied(err) ? 'denied' : 'error');
    }
  }, [user, jobId]);

  useEffect(() => {
    if (!jobId) void loadJobs();
    else void loadJob();
  }, [jobId, loadJobs, loadJob]);

  // ── Question and cards ────────────────────────────────────────────

  const questions = useMemo(() => {
    const first = invites[0];
    return first ? [...first.kitSnapshot].sort((a, b) => a.order - b.order) : [];
  }, [invites]);

  const question = questions.find((q) => q.id === questionParam) ?? questions[0];

  const cards: Card[] = useMemo(() => {
    if (!question || !user) return [];
    return invites.flatMap((iv) => {
      const a = iv.answers.find((x) => x.questionId === question.id);
      if (!a) return [];
      const mine = reviews[iv.id]?.scores.find((s) => s.panelistId === user.id);
      const score = mine?.perQuestion.find((p) => p.questionId === question.id)?.score ?? null;
      return [{ id: iv.id, iv, durationSec: a.durationSec, restarts: answerRestarts(a), score, submittedAtMs: iv.submittedAt?.toMillis() ?? 0 }];
    });
  }, [invites, question, reviews, user]);

  // AC-19: candidates who used every attempt on this question have no card; say how many (a count, so blind mode holds).
  const notAnsweredCount = useMemo(
    () => (question ? invites.filter((iv) => notAnsweredIds(iv).has(question.id)).length : 0),
    [invites, question]
  );

  const sorted = useMemo(() => compareSort(cards, mode, seed), [cards, mode, seed]);
  orderRef.current = sorted.map((c) => c.id);

  // ── Playback: one at a time, URLs on demand ───────────────────────

  const pauseAllExcept = useCallback((keep: string | null) => {
    elements.current.forEach((el, id) => {
      if (id !== keep && !el.paused) el.pause();
    });
  }, []);

  const startElement = useCallback((id: string) => {
    const el = elements.current.get(id);
    if (!el) return false;
    pauseAllExcept(id);
    el.defaultPlaybackRate = rate.current;
    el.playbackRate = rate.current;
    void el.play().catch(() => undefined);
    return true;
  }, [pauseAllExcept]);

  const request = useCallback(
    async (card: Card) => {
      if (!question) return;
      const existing = media[card.id];
      wantPlay.current = card.id;
      pauseAllExcept(card.id);
      if (existing?.kind === 'ready' && existing.expiresAtMs > Date.now()) {
        wantPlay.current = null;
        startElement(card.id);
        return;
      }
      if (existing?.kind === 'loading') return;
      if (existing?.kind === 'changed') {
        // Cannot be played (logged when it was found): play-all goes on to the next card.
        wantPlay.current = null;
        if (sequenceOn.current) advanceRef.current(card.id);
        return;
      }
      setMedia((prev) => ({ ...prev, [card.id]: { kind: 'loading' } }));
      try {
        const res = await getVideoPlaybackUrl({ interviewId: card.id, questionId: question.id });
        setMedia((prev) => ({
          ...prev,
          [card.id]: {
            kind: 'ready',
            url: res.url,
            audioOnly: res.audioOnly,
            expiresAtMs: Date.now() + Math.max(0, res.expiresInSec - 60) * 1000,
          },
        }));
      } catch (err) {
        console.error('Compare: playback URL failed', err);
        if (errMessage(err).includes('changed after submission')) {
          setMedia((prev) => ({ ...prev, [card.id]: { kind: 'changed' } }));
        } else {
          setMedia((prev) => ({ ...prev, [card.id]: { kind: 'error' } }));
          toast.error('That recording could not be loaded.');
        }
        wantPlay.current = null;
        if (sequenceOn.current) advanceRef.current(card.id);
      }
    },
    [media, question, pauseAllExcept, startElement]
  );

  const cardById = useCallback((id: string) => sorted.find((c) => c.id === id), [sorted]);

  /** Play-all: the card after `id` in the current order, or stop at the end. */
  const advanceFrom = (id: string) => {
    const order = orderRef.current;
    const next = order[order.indexOf(id) + 1];
    const nextCard = next ? cardById(next) : undefined;
    if (nextCard) void request(nextCard);
    else stopAll();
  };
  advanceRef.current = advanceFrom;

  const onEnded = (id: string) => {
    setPlayingId((cur) => (cur === id ? null : cur));
    if (!sequenceOn.current) return;
    advanceFrom(id);
  };

  /** The media itself failed (missing object, decode error, expired URL): show the retry button, and keep play-all going. */
  const onMediaError = (id: string) => {
    setPlayingId((cur) => (cur === id ? null : cur));
    setMedia((prev) => ({ ...prev, [id]: { kind: 'error' } }));
    if (wantPlay.current === id) wantPlay.current = null;
    toast.error('That recording could not be played.');
    if (sequenceOn.current) advanceFrom(id);
  };

  const stopAll = () => {
    sequenceOn.current = false;
    wantPlay.current = null;
    setSequencing(false);
    pauseAllExcept(null);
  };

  const playAll = () => {
    const first = sorted[0];
    if (!first) return;
    sequenceOn.current = true;
    setSequencing(true);
    void request(first);
  };

  const attach = (id: string) => (el: HTMLMediaElement | null) => {
    if (el) elements.current.set(id, el);
    else elements.current.delete(id);
  };

  const onLoaded = (id: string) => {
    if (wantPlay.current === id) {
      wantPlay.current = null;
      startElement(id);
    }
  };

  const chooseMode = (m: CompareSortMode) => {
    setMode(m);
    if (m === 'random') setSeed(Math.floor(Math.random() * 2147483647));
  };

  const setQuestion = (qid: string) => {
    stopAll();
    setMedia({});
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('question', qid);
      return next;
    });
  };

  // ── Render ────────────────────────────────────────────────────────

  const heading = (
    <div>
      <h1 className="text-2xl font-semibold text-autumn-charcoal">Compare answers</h1>
      <p className="text-muted-foreground mt-1">Watch one question across every candidate, one at a time.</p>
    </div>
  );

  if (!jobId) {
    return (
      <div className="space-y-6">
        {heading}
        <div className="bg-card rounded-lg border border-border p-6 space-y-3 max-w-lg" data-testid="vi-compare-job-picker">
          <label htmlFor="compare-job" className="text-sm font-medium text-autumn-charcoal">
            Choose a job
          </label>
          {jobsState === 'loading' ? (
            <Skeleton className="h-9 w-full" />
          ) : jobsState === 'error' ? (
            <div className="flex items-center gap-3 text-sm text-muted-foreground">
              The jobs could not be loaded.
              <Button variant="outline" size="sm" onClick={() => void loadJobs()}>
                Retry
              </Button>
            </div>
          ) : jobs.length === 0 ? (
            <p className="text-sm text-muted-foreground">There are no jobs to compare yet.</p>
          ) : (
            <Select value="" onValueChange={(v) => setParams({ job: v })}>
              <SelectTrigger id="compare-job" className="w-full">
                <SelectValue placeholder="Pick a job" />
              </SelectTrigger>
              <SelectContent>
                {jobs.map((j) => (
                  <SelectItem key={j.id} value={j.id}>
                    {j.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>
    );
  }

  if (state === 'loading') {
    return (
      <div className="space-y-6" data-testid="vi-compare-loading">
        {heading}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-64 w-full" />
          ))}
        </div>
      </div>
    );
  }

  if (state === 'denied') {
    return (
      <div className="bg-card rounded-lg border border-border p-12 text-center space-y-3" data-testid="vi-compare-denied">
        <ShieldAlert className="size-8 mx-auto text-muted-foreground" />
        <p className="text-autumn-charcoal font-medium">You do not have access to this job's video interviews.</p>
        <Button asChild variant="outline">
          <Link to={base}>Back to video interviews</Link>
        </Button>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="bg-card rounded-lg border border-border p-12 text-center space-y-3" data-testid="vi-compare-error">
        <AlertTriangle className="size-8 mx-auto text-autumn-red" />
        <p className="text-muted-foreground">The answers could not be loaded.</p>
        <Button variant="outline" onClick={() => void loadJob()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between pr-14 gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-autumn-charcoal">Compare answers</h1>
            <p className="text-muted-foreground mt-1">{job?.title}</p>
          </div>
          <label className="flex items-center gap-2 text-sm text-autumn-charcoal">
            <EyeOff className="size-4 text-muted-foreground" />
            Blind review
            <Switch checked={blind} onCheckedChange={setBlind} data-testid="vi-blind-toggle" aria-label="Blind review" />
          </label>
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

        {invites.length === 0 || !question ? (
          <div className="bg-card rounded-lg border border-border p-12 text-center space-y-3" data-testid="vi-compare-empty">
            <Video className="size-8 mx-auto text-muted-foreground" />
            <p className="text-muted-foreground">No candidates have submitted a video interview for this job yet.</p>
            <Button asChild variant="outline">
              <Link to={base}>Back to video interviews</Link>
            </Button>
          </div>
        ) : (
          <>
            <div className="bg-card rounded-lg border border-border p-4 flex flex-wrap items-center gap-3">
              <Select value={question.id} onValueChange={setQuestion}>
                <SelectTrigger className="w-full md:w-96" aria-label="Question" data-testid="vi-compare-question">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {questions.map((q, i) => (
                    <SelectItem key={q.id} value={q.id}>
                      {i + 1}. {q.text.length > 80 ? `${q.text.slice(0, 80)}...` : q.text}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <div className="flex items-center gap-1" role="group" aria-label="Sort order">
                <span className="text-sm text-muted-foreground mr-1">Sort</span>
                {(
                  [
                    ['score', 'Score'],
                    ['submitted', 'Submitted'],
                  ] as const
                ).map(([m, label]) => (
                  <Button
                    key={m}
                    size="sm"
                    variant={mode === m ? 'default' : 'outline'}
                    aria-pressed={mode === m}
                    onClick={() => chooseMode(m)}
                    className={mode === m ? 'bg-autumn-primary text-white hover:bg-autumn-dark' : ''}
                  >
                    {label}
                  </Button>
                ))}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="sm"
                      variant={mode === 'random' ? 'default' : 'outline'}
                      aria-pressed={mode === 'random'}
                      data-testid="vi-sort-random"
                      onClick={() => chooseMode('random')}
                      className={mode === 'random' ? 'bg-autumn-primary text-white hover:bg-autumn-dark' : ''}
                    >
                      <Shuffle className="size-4 mr-1" />
                      Random
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Random order helps avoid the bias of always watching candidates in the same order.</TooltipContent>
                </Tooltip>
              </div>

              <div className="ml-auto">
                {sequencing ? (
                  <Button variant="outline" onClick={stopAll} data-testid="vi-stop-all">
                    <Square className="size-4 mr-2" />
                    Stop
                  </Button>
                ) : (
                  <Button
                    className="bg-autumn-primary text-white hover:bg-autumn-dark"
                    disabled={sorted.length === 0}
                    onClick={playAll}
                    data-testid="vi-play-all"
                  >
                    <Play className="size-4 mr-2" />
                    Play all in sequence
                  </Button>
                )}
              </div>
            </div>

            {sorted.length === 0 ? (
              <div className="bg-card rounded-lg border border-border p-12 text-center text-muted-foreground" data-testid="vi-compare-no-answers">
                Nobody has an answer recorded for this question.
              </div>
            ) : (
              <>
              {notAnsweredCount > 0 && (
                <p className="text-sm text-muted-foreground" data-testid="vi-compare-not-answered">
                  {notAnsweredCount} {notAnsweredCount === 1 ? 'candidate' : 'candidates'} did not answer this question (every attempt used).
                </p>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4" data-testid="vi-compare-grid">
                {sorted.map((c, i) => {
                  const view = blindCandidate({ interviewId: c.id, name: c.iv.candidateName }, blind);
                  const m = media[c.id];
                  return (
                    <div
                      key={c.id}
                      data-testid="vi-compare-card"
                      className={`bg-card rounded-lg border p-3 space-y-3 ${
                        playingId === c.id ? 'border-autumn-primary' : 'border-border'
                      }`}
                    >
                      <div className="rounded-lg bg-autumn-charcoal overflow-hidden aspect-video flex items-center justify-center">
                        {m?.kind === 'ready' ? (
                          m.audioOnly ? (
                            // eslint-disable-next-line jsx-a11y/media-has-caption
                            <audio
                              ref={attach(c.id)}
                              src={m.url}
                              controls
                              preload="metadata"
                              className="w-full px-4"
                              onLoadedMetadata={() => onLoaded(c.id)}
                              onPlay={() => {
                                pauseAllExcept(c.id);
                                setPlayingId(c.id);
                              }}
                              onPause={() => setPlayingId((cur) => (cur === c.id ? null : cur))}
                              onEnded={() => onEnded(c.id)}
                              onError={() => onMediaError(c.id)}
                            />
                          ) : (
                            // eslint-disable-next-line jsx-a11y/media-has-caption
                            <video
                              ref={attach(c.id)}
                              src={m.url}
                              controls
                              playsInline
                              preload="metadata"
                              className="w-full h-full"
                              onLoadedMetadata={() => onLoaded(c.id)}
                              onPlay={() => {
                                pauseAllExcept(c.id);
                                setPlayingId(c.id);
                              }}
                              onPause={() => setPlayingId((cur) => (cur === c.id ? null : cur))}
                              onEnded={() => onEnded(c.id)}
                              onError={() => onMediaError(c.id)}
                            />
                          )
                        ) : m?.kind === 'loading' ? (
                          <Skeleton className="size-full rounded-none" />
                        ) : m?.kind === 'changed' ? (
                          <p className="px-4 text-center text-sm text-white/80">
                            This recording changed after it was submitted, so it can't be played. This has been logged.
                          </p>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void request(c)}
                            aria-label={`Play ${view.name}'s answer`}
                            data-testid="vi-card-play"
                            className="size-full flex flex-col items-center justify-center gap-2 text-white/90 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <Play className="size-10" />
                            <span className="text-xs">{m?.kind === 'error' ? 'Could not load. Try again' : mmss(c.durationSec)}</span>
                          </button>
                        )}
                      </div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-medium text-autumn-charcoal truncate" data-testid="vi-card-name">
                            {view.name}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {mmss(c.durationSec)} {mode === 'random' ? '' : `· #${i + 1}`}
                          </p>
                          {restartLabel(c.restarts) && (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <p className="text-xs text-muted-foreground cursor-help w-fit" tabIndex={0} data-testid="vi-card-restarts">
                                  {restartLabel(c.restarts)}
                                </p>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-64">{RESTART_TIP}</TooltipContent>
                            </Tooltip>
                          )}
                        </div>
                        <span
                          data-testid="vi-card-score"
                          className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                            c.score === null
                              ? 'bg-muted text-muted-foreground border-border'
                              : 'bg-autumn-green/10 text-autumn-green border-autumn-green/30'
                          }`}
                        >
                          {c.score === null ? 'Not scored' : `Your score ${c.score}`}
                        </span>
                      </div>
                      <Button asChild variant="ghost" size="sm" className="w-full">
                        <Link to={`${base}/${c.id}`}>Open full review</Link>
                      </Button>
                    </div>
                  );
                })}
              </div>
              </>
            )}
          </>
        )}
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
export function VideoCompare() {
  return (
    <div className="p-8 max-w-7xl mx-auto">
      <VideoCompareBody />
    </div>
  );
}
