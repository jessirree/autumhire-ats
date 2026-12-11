// Video interviews (Wave 3): one question's recorder and everything the
// candidate sees for it.
//
// WHY ONE HOOK PER QUESTION: the recorder drops an in-flight take when a hook
// is pointed at another question (setQuestion), so a slot is created per
// question and keeps its component instance (and its controller) for as long
// as its upload is running. The runner keeps a slot mounted after it stops
// being the current question; it then renders only a slim upload row. NEVER
// unmount a slot whose state is 'uploading': unmounting disposes the
// controller and aborts the upload.
//
// The question's text is not rendered until its think timer has started
// (state reached 'countdown', or 'recording' when thinkSeconds is 0).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, CloudUpload, Mic, WifiOff } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Progress } from '../../../components/ui/progress';
import {
  useRecorder,
  type RecorderEnv,
  type RecorderError,
  type RecorderProgress,
  type RecorderResult,
  type RecorderStatus,
  type SessionQuestion,
} from '../../../lib/videoRecorder';
import { cn } from '../../../lib/utils';
import { formatClock, plural } from './copy';
import { RecordingIndicator } from './RecordingIndicator';
import { RecorderErrorView } from './RecorderErrorView';

export type FatalKind = 'replaced' | 'expired';

export interface QuestionSlotProps {
  question: SessionQuestion;
  /** 1-based position and total, for the copy. */
  number: number;
  total: number;
  /** Absent for practice, which is never uploaded. */
  token?: string;
  practice: boolean;
  progress?: RecorderProgress;
  allowAudioOnly: boolean;
  audioOnly: boolean;
  lowBandwidth: boolean;
  env: RecorderEnv;
  /** True once the answer was handed to the background upload. The slot then shows a slim row only. */
  background: boolean;
  /** Background rows may start a new take only while the current slot is not mid-take. */
  canReopen: boolean;
  onSubmitted(questionId: string, result: RecorderResult): void;
  onStatus?(questionId: string, status: RecorderStatus | null): void;
  onFatal?(kind: FatalKind, error: RecorderError): void;
  onUseAudioOnly?(): void;
  onSkip?(questionId: string): void;
  onReopen?(questionId: string): void;
  /** The controller switched itself to low-bandwidth mode (the oversize recovery); later questions should start in it too. */
  onLowBandwidth?(): void;
}

const PRIMARY = 'h-12 w-full bg-autumn-primary text-base text-white hover:bg-autumn-dark';
const SECONDARY = 'h-12 w-full border-border bg-card text-base hover:bg-muted';
const MILESTONES: ReadonlySet<number> = new Set([60, 30, 15, 10, 5]);

function reached(status: RecorderStatus): boolean {
  switch (status) {
    case 'countdown':
    case 'recording':
    case 'stopping':
    case 'review':
    case 'uploading':
    case 'submitted':
      return true;
    case 'idle':
    case 'requesting-permission':
    case 'ready':
    case 'error':
      return false;
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}

export function QuestionSlot(props: QuestionSlotProps) {
  const { question, number, total, token, practice, progress, allowAudioOnly, audioOnly, lowBandwidth, env, background, canReopen } = props;
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  const rec = useRecorder({
    question,
    audioOnly,
    lowBandwidth,
    onSubmitted: (result) => latest.current.onSubmitted(question.id, result),
    token,
    practice,
    sessionEstablished: practice ? undefined : true,
    allowAudioOnly,
    progress,
    env,
  });
  const status = rec.state.status;
  const questionId = question.id;

  // Tell the runner what this slot is doing (it decides when to move on).
  useEffect(() => {
    latest.current.onStatus?.(questionId, status);
  }, [questionId, status]);
  useEffect(
    () => () => {
      latest.current.onStatus?.(questionId, null);
    },
    [questionId]
  );

  // Links and deadlines are the page's business: full-screen, no retry here.
  // Only code 'expired' (deadline, cancelled, link no longer valid, already
  // submitted) closes the whole interview. A per-question 'contact-recruiter'
  // (an answer still too large, or no attempts left after a refused retry)
  // ends this question only: the slot offers Continue, and answers still
  // uploading in the background are not aborted.
  const error = rec.error;
  useEffect(() => {
    if (!error) return;
    if (error.recovery === 'use-new-link') latest.current.onFatal?.('replaced', error);
    else if (error.recovery === 'contact-recruiter' && error.code === 'expired') latest.current.onFatal?.('expired', error);
  }, [error]);

  // The oversize recovery turns low-bandwidth on inside the controller; tell the page so the next question keeps it.
  const recLowBandwidth = rec.lowBandwidth;
  useEffect(() => {
    if (recLowBandwidth && !lowBandwidth) latest.current.onLowBandwidth?.();
  }, [recLowBandwidth, lowBandwidth]);

  // Text appears when the think timer has started, and may stay after that.
  const [revealed, setRevealed] = useState(false);
  const isReached = reached(status);
  if (isReached && !revealed) setRevealed(true);
  const showText = revealed || isReached;

  // Screen-reader announcements: at state changes and a few milestones, never every second.
  const [announcement, setAnnouncement] = useState('');
  const previousStatus = useRef<RecorderStatus>(status);
  const secondsLeft = rec.secondsLeft;
  useEffect(() => {
    const changed = previousStatus.current !== status;
    previousStatus.current = status;
    if (status === 'countdown' && (changed || MILESTONES.has(secondsLeft))) {
      setAnnouncement(`Recording starts in ${secondsLeft} seconds.`);
    } else if (status === 'recording' && (changed || MILESTONES.has(secondsLeft))) {
      setAnnouncement(changed ? `Recording. You have ${secondsLeft} seconds.` : `${secondsLeft} seconds left.`);
    } else if (changed && status === 'review') {
      setAnnouncement('Recording finished. You can watch it back.');
    }
  }, [status, secondsLeft]);

  const label = practice ? 'Practice question' : `Question ${number} of ${total}`;

  // ── Slim row: background upload (or the moment before the runner moves on) ──
  const showRow = !practice && (background || status === 'uploading' || status === 'submitted');
  if (showRow) {
    return (
      <UploadRow
        number={number}
        status={status}
        phase={rec.state.status === 'uploading' ? rec.state.phase : null}
        uploadProgress={rec.uploadProgress}
        error={error}
        attemptsLeft={rec.attemptsLeft}
        canReopen={canReopen}
        onRetryUpload={rec.retryUpload}
        onRecordAgain={() => {
          rec.retake();
          latest.current.onReopen?.(questionId);
        }}
        onSkip={() => latest.current.onSkip?.(questionId)}
      />
    );
  }

  // ── Active question ──
  if (error) {
    return (
      <div className="order-2">
        <RecorderErrorView
          error={error}
          attemptsLeft={rec.attemptsLeft}
          actions={{
            retryDevices: rec.retryDevices,
            retryUpload: rec.retryUpload,
            retake: rec.retake,
            useAudioOnly: allowAudioOnly && props.onUseAudioOnly ? () => latest.current.onUseAudioOnly?.() : undefined,
            skipQuestion: practice ? undefined : () => latest.current.onSkip?.(questionId),
          }}
        />
      </div>
    );
  }

  const inReview = rec.state.status === 'review';
  const timerVisible = status === 'countdown' || status === 'recording';
  const left = secondsLeft;
  const timerTone =
    status === 'recording'
      ? left <= 5
        ? 'text-autumn-red motion-safe:animate-pulse motion-safe:[animation-duration:0.6s]'
        : left <= 15
          ? 'text-autumn-orange'
          : 'text-autumn-charcoal'
      : 'text-autumn-charcoal';

  return (
    <div className="order-2 flex flex-col gap-4" data-testid="vi-question-slot" data-question-id={questionId}>
      <div className="grid gap-4 md:grid-cols-2 md:items-start">
        <div className="min-w-0 rounded-lg border border-border bg-card p-4 sm:p-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{label}</h2>
          {showText ? (
            <>
              <p data-testid="vi-question-text" className="mt-2 break-words text-lg leading-relaxed text-foreground">
                {question.text}
              </p>
              {question.guidance ? <p className="mt-2 break-words text-sm text-muted-foreground">{question.guidance}</p> : null}
            </>
          ) : (
            <p className="mt-2 text-base text-foreground">
              Take a moment to get comfortable. When you press the button, the question appears and your thinking time starts.
            </p>
          )}
          <ul className="mt-4 space-y-1 text-sm text-muted-foreground">
            <li>
              {question.thinkSeconds > 0
                ? `${question.thinkSeconds} seconds to think, then up to ${question.maxSeconds} seconds to answer.`
                : `Up to ${question.maxSeconds} seconds to answer. Recording starts right away.`}
            </li>
            {practice ? null : (
              <li data-testid="vi-attempts">
                {rec.attemptsLeft} {plural(rec.attemptsLeft, 'try', 'tries')} left for this question.
              </li>
            )}
            {rec.lowBandwidth ? <li>Low-bandwidth mode is on. Your video will be smaller.</li> : null}
          </ul>
          {rec.offline ? (
            <p role="status" className="mt-3 flex items-center gap-2 text-sm text-autumn-orange">
              <WifiOff aria-hidden="true" className="size-4 shrink-0" />
              You are offline. We will carry on when you are back.
            </p>
          ) : null}
        </div>

        <div className="min-w-0">
          <div className="relative aspect-[3/4] max-h-[60vh] w-full overflow-hidden rounded-lg bg-autumn-charcoal md:aspect-video md:max-h-none">
            {rec.state.status === 'review' ? (
              audioOnly ? (
                <div className="flex size-full items-center justify-center p-4">
                  <audio key={rec.state.playbackUrl} src={rec.state.playbackUrl} controls className="w-full" data-testid="vi-playback" />
                </div>
              ) : (
                // Playback is never mirrored: only the live preview is.
                <video key={rec.state.playbackUrl} src={rec.state.playbackUrl} controls playsInline className="size-full object-contain" data-testid="vi-playback" />
              )
            ) : audioOnly ? (
              <div className="flex size-full flex-col items-center justify-center gap-2 text-white">
                <Mic aria-hidden="true" className="size-10" />
                <p className="text-sm">Audio only</p>
              </div>
            ) : (
              <video ref={rec.previewRef} muted playsInline autoPlay className="size-full -scale-x-100 object-cover" aria-label="Your camera preview" />
            )}
            <div className="absolute left-2 top-2 rounded-full bg-card/90 px-2.5 py-1">
              <RecordingIndicator status={status} secondsLeft={left} />
            </div>
            {rec.previewNeedsTap && !inReview && !audioOnly ? (
              <button
                type="button"
                onClick={rec.resumePreview}
                className="absolute inset-0 flex items-center justify-center rounded-lg bg-autumn-charcoal/80 p-4 text-center text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-white"
              >
                Tap here to show your camera
              </button>
            ) : null}
          </div>

          {timerVisible ? (
            <p data-testid="vi-timer" className="mt-3 flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
              {status === 'countdown' ? (
                <>
                  <span className="text-sm">Recording starts in</span>
                  <span className={cn('font-mono text-3xl font-semibold tabular-nums', timerTone)}>{formatClock(left)}</span>
                </>
              ) : (
                <>
                  <span className={cn('font-mono text-3xl font-semibold tabular-nums', timerTone)}>{formatClock(left)}</span>
                  <span className="text-sm">left to answer</span>
                </>
              )}
            </p>
          ) : null}
          <p className="sr-only" aria-live="polite" role="status">
            {announcement}
          </p>
        </div>
      </div>

      <div className="sticky bottom-0 z-10 -mx-4 flex flex-col gap-3 bg-background/95 px-4 py-3 backdrop-blur md:static md:mx-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
        {controls()}
      </div>
    </div>
  );

  function controls(): ReactNode {
    switch (rec.state.status) {
      case 'idle':
      case 'requesting-permission':
        return (
          <>
            <Button type="button" data-testid="vi-show-question" disabled className={PRIMARY}>
              {showText ? 'Start when you are ready' : "I'm ready, show the question"}
            </Button>
            <p className="text-center text-sm text-muted-foreground">Getting your {audioOnly ? 'microphone' : 'camera'} ready. Please choose Allow if asked.</p>
          </>
        );
      case 'ready':
        return (
          <Button type="button" data-testid="vi-show-question" onClick={rec.start} className={PRIMARY}>
            {showText ? 'Start when you are ready' : "I'm ready, show the question"}
          </Button>
        );
      case 'countdown':
        return (
          <Button type="button" data-testid="vi-start-now" onClick={rec.startNow} className={PRIMARY}>
            Start now
          </Button>
        );
      case 'recording':
        return (
          <Button type="button" data-testid="vi-stop" onClick={rec.stopEarly} className="h-12 w-full bg-autumn-red text-base text-white hover:bg-autumn-red/90">
            Stop
          </Button>
        );
      case 'stopping':
        return (
          <Button type="button" disabled className={PRIMARY}>
            Saving your answer...
          </Button>
        );
      case 'review':
        return (
          <>
            <Button type="button" data-testid="vi-keep" onClick={rec.keep} className={PRIMARY}>
              Use this answer
            </Button>
            {rec.attemptsLeft > 0 ? (
              <Button type="button" variant="outline" data-testid="vi-retake" onClick={rec.retake} className={SECONDARY}>
                Record again ({rec.attemptsLeft} left)
              </Button>
            ) : null}
          </>
        );
      case 'uploading':
        // Shown as a row (see showRow); never a full panel.
        return null;
      case 'submitted':
        return (
          <p data-testid="vi-practice-done" className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card p-4 text-sm text-foreground">
            <CheckCircle2 aria-hidden="true" className="size-5 text-autumn-green" />
            That is the practice done. Well done.
          </p>
        );
      case 'error':
        // Handled above, before this panel renders.
        return null;
      default: {
        const unreachable: never = rec.state;
        return unreachable;
      }
    }
  }
}

function UploadRow(props: {
  number: number;
  status: RecorderStatus;
  phase: 'upload' | 'finalize' | null;
  uploadProgress: number;
  error: RecorderError | null;
  attemptsLeft: number;
  canReopen: boolean;
  onRetryUpload(): void;
  onRecordAgain(): void;
  onSkip(): void;
}) {
  const { number, status, phase, uploadProgress, error, attemptsLeft, canReopen } = props;
  let title: string;
  let detail: string | null = null;
  let action: ReactNode = null;

  if (error) {
    title = error.message;
    detail = error.action;
    switch (error.recovery) {
      case 'retry-upload':
        action = (
          <Button type="button" data-testid="vi-retry-upload" onClick={props.onRetryUpload} className="h-11 w-full bg-autumn-primary text-white hover:bg-autumn-dark sm:w-auto">
            Try again
          </Button>
        );
        break;
      case 'retake':
      case 'rerecord-low-bandwidth': {
        const lowBw = error.recovery === 'rerecord-low-bandwidth';
        if (lowBw) {
          title = `Your answer to question ${number} was too large for your connection.`;
          detail = 'Recording again in low-bandwidth mode makes it smaller. This does not use up another attempt.';
        }
        action =
          attemptsLeft > 0 ? (
            <div className="flex flex-col gap-1">
              <Button
                type="button"
                data-testid="vi-record-again"
                disabled={!canReopen}
                onClick={props.onRecordAgain}
                className="h-11 w-full bg-autumn-primary text-white hover:bg-autumn-dark sm:w-auto"
              >
                {lowBw ? `Record question ${number} again in low-bandwidth mode` : `Record question ${number} again`}
              </Button>
              {canReopen ? null : <p className="text-xs text-muted-foreground">Finish your current answer first.</p>}
            </div>
          ) : (
            <Button type="button" data-testid="vi-next-question" onClick={props.onSkip} className="h-11 w-full bg-autumn-primary text-white hover:bg-autumn-dark sm:w-auto">
              Continue
            </Button>
          );
        break;
      }
      case 'next-question':
        action = (
          <Button type="button" data-testid="vi-next-question" onClick={props.onSkip} className="h-11 w-full bg-autumn-primary text-white hover:bg-autumn-dark sm:w-auto">
            Continue
          </Button>
        );
        break;
      case 'use-new-link':
        // The page replaces the whole screen (onFatal); nothing to offer in the row.
        break;
      case 'contact-recruiter':
      case 'switch-browser':
      case 'unblock-permission':
      case 'audio-only':
      case 'retry-devices':
        // 'expired' closes the whole interview (onFatal). Anything else here
        // cannot be fixed from this row (the camera is already released, or the
        // server will take no more for this question), so the message says
        // what to do and Continue moves on: never a row with no way out.
        if (error.code !== 'expired') {
          action = (
            <Button type="button" data-testid="vi-next-question" onClick={props.onSkip} className="h-11 w-full bg-autumn-primary text-white hover:bg-autumn-dark sm:w-auto">
              Continue
            </Button>
          );
        }
        break;
      default: {
        const unreachable: never = error.recovery;
        return unreachable;
      }
    }
  } else if (status === 'submitted') {
    title = `Question ${number} sent`;
  } else if (status === 'uploading') {
    title = phase === 'finalize' ? `Finishing question ${number}` : `Uploading your answer to question ${number}`;
  } else {
    title = `Getting question ${number} ready to record again`;
  }

  const sent = status === 'submitted' && !error;
  const percent = Math.round(Math.min(1, Math.max(0, uploadProgress)) * 100);
  return (
    <div
      data-testid="vi-upload-row"
      data-status={status}
      data-question-number={number}
      className="order-1 rounded-lg border border-border bg-card p-3"
    >
      <div className="flex items-start gap-3">
        {sent ? (
          <CheckCircle2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-autumn-green" />
        ) : (
          <CloudUpload aria-hidden="true" className={cn('mt-0.5 size-5 shrink-0', error ? 'text-autumn-orange' : 'text-autumn-blue')} />
        )}
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-medium text-foreground">{title}</p>
          {detail ? <p className="mt-0.5 break-words text-sm text-muted-foreground">{detail}</p> : null}
          {status === 'uploading' && !error ? (
            <Progress
              value={percent}
              aria-label={`Upload progress for question ${number}`}
              className="mt-2 h-1.5 bg-autumn-blue/20 [&_[data-slot=progress-indicator]]:bg-autumn-blue"
            />
          ) : null}
          {action ? <div className="mt-3">{action}</div> : null}
        </div>
      </div>
    </div>
  );
}
