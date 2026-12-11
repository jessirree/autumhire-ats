// Video interviews (Wave 3): the question runner, 05-ui-spec section 1.4.
//
// BACKGROUND UPLOAD. One <QuestionSlot key={question.id}> per question that is
// "current" or "still uploading", all in ONE list so a slot keeps its component
// instance (and its recorder controller) when it stops being current. When the
// current slot reaches 'uploading' the runner records it as a background upload
// and the next unanswered question becomes current; the old slot stays mounted
// and renders only a slim row. A slot leaves the list only after 'submitted'.
// Never unmount a slot that is uploading: that aborts the upload.
//
// "Current" is derived, not stored: the question the candidate asked to
// record again, else the first question that is neither resolved (answered or
// skipped) nor uploading in the background.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Progress } from '../../../components/ui/progress';
import type { RecorderError, RecorderProgress, RecorderResult, RecorderEnv, RecorderStatus } from '../../../lib/videoRecorder';
import type { ViSessionResponse } from '../../../services/videoInterviewService';
// The token module imports no Firebase (the /vi flow never loads Auth).
import { ViApiError, viSkipQuestion } from '../../../services/videoInterviewTokenApi';
import { toRecorderErrorForLink } from '../../../lib/videoRecorder';
import { QuestionSlot, type FatalKind } from './QuestionSlot';

export interface RunnerOutcome {
  /** Seconds, for answers recorded in this visit. */
  durations: Record<string, number>;
  skipped: string[];
}

interface Props {
  token: string;
  session: ViSessionResponse;
  env: RecorderEnv;
  audioOnly: boolean;
  lowBandwidth: boolean;
  onUseAudioOnly(): void;
  onFatal(kind: FatalKind, error: RecorderError): void;
  onDone(outcome: RunnerOutcome): void;
  onLowBandwidth?(): void;
}

/** Statuses in which a take is under way or being looked at: the camera is in use and the take would be lost. */
function idleLike(status: RecorderStatus | null | undefined): boolean {
  if (status === null || status === undefined) return true;
  switch (status) {
    case 'idle':
    case 'requesting-permission':
    case 'ready':
    case 'error':
      return true;
    case 'countdown':
    case 'recording':
    case 'stopping':
    case 'review':
    case 'uploading':
    case 'submitted':
      return false;
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}

export function QuestionRunner({ token, session, env, audioOnly, lowBandwidth, onUseAudioOnly, onFatal, onDone, onLowBandwidth }: Props) {
  const questions = useMemo(() => [...session.questions].sort((a, b) => a.order - b.order), [session.questions]);
  const progressById = useMemo(() => {
    const map = new Map<string, RecorderProgress>();
    for (const p of session.progress) map.set(p.questionId, { attemptsUsed: p.attemptsUsed, pendingAttempt: p.pendingAttempt });
    for (const q of questions) if (!map.has(q.id)) map.set(q.id, { attemptsUsed: 0, pendingAttempt: null });
    return map;
  }, [session.progress, questions]);

  const [answered, setAnswered] = useState<ReadonlySet<string>>(
    () => new Set(session.progress.filter((p) => p.answered).map((p) => p.questionId))
  );
  // AC-19: questions the server has marked not answered (the candidate used every attempt and moved on).
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(
    () => new Set(session.progress.filter((p) => p.notAnswered && !p.answered).map((p) => p.questionId))
  );
  const [skipProblem, setSkipProblem] = useState<string | null>(null);
  const skipping = useRef(new Set<string>());
  const [background, setBackground] = useState<ReadonlySet<string>>(() => new Set());
  const [reopenId, setReopenId] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Readonly<Record<string, RecorderStatus | undefined>>>({});
  const [serverSaysDone, setServerSaysDone] = useState(false);
  const durations = useRef<Record<string, number>>({});

  const currentId = useMemo(() => {
    if (reopenId !== null && !answered.has(reopenId)) return reopenId;
    const next = questions.find((q) => !answered.has(q.id) && !skipped.has(q.id) && !background.has(q.id));
    return next ? next.id : null;
  }, [reopenId, answered, skipped, background, questions]);

  const onStatus = useCallback(
    (questionId: string, status: RecorderStatus | null) => {
      setStatuses((prev) => {
        if (prev[questionId] === (status ?? undefined)) return prev;
        const next = { ...prev };
        if (status === null) delete next[questionId];
        else next[questionId] = status;
        return next;
      });
      // The answer has been handed to the upload: move on to the next question now.
      if (status === 'uploading') {
        setBackground((prev) => (prev.has(questionId) ? prev : new Set(prev).add(questionId)));
        setReopenId((prev) => (prev === questionId ? null : prev));
      }
    },
    []
  );

  const onSubmitted = useCallback((questionId: string, result: RecorderResult) => {
    durations.current[questionId] = result.durationSec;
    setAnswered((prev) => new Set(prev).add(questionId));
    setBackground((prev) => {
      if (!prev.has(questionId)) return prev;
      const next = new Set(prev);
      next.delete(questionId);
      return next;
    });
    setReopenId((prev) => (prev === questionId ? null : prev));
    if (result.allAnswered === true) setServerSaysDone(true);
  }, []);

  // A skipped question is resolved: it also leaves the background set, or
  // "Sending your answers" would wait for it forever (finished needs
  // background.size === 0).
  const markSkipped = useCallback((questionId: string) => {
    setSkipped((prev) => new Set(prev).add(questionId));
    setBackground((prev) => {
      if (!prev.has(questionId)) return prev;
      const next = new Set(prev);
      next.delete(questionId);
      return next;
    });
    setReopenId((prev) => (prev === questionId ? null : prev));
  }, []);

  // AC-19 (D-partial): the server marks the question not answered, after
  // checking every attempt was used, and submits the interview as partial
  // when nothing else is open. Only then does the runner move on.
  const onFatalRef = useRef(onFatal);
  useEffect(() => {
    onFatalRef.current = onFatal;
  });
  const onSkip = useCallback(
    (questionId: string) => {
      if (skipping.current.has(questionId)) return;
      skipping.current.add(questionId);
      setSkipProblem(null);
      viSkipQuestion(token, { questionId })
        .then((res) => {
          markSkipped(questionId);
          if (res.submitted) setServerSaysDone(true);
        })
        .catch((err: unknown) => {
          console.error('viSkipQuestion failed', err);
          if (err instanceof ViApiError) {
            if (err.code === 'already_submitted') {
              markSkipped(questionId);
              setServerSaysDone(true);
              return;
            }
            if (err.code === 'expired' || err.code === 'cancelled' || err.code === 'unauthorized') {
              const error = toRecorderErrorForLink(err, true);
              onFatalRef.current(error.recovery === 'use-new-link' ? 'replaced' : 'expired', error);
              return;
            }
            if (err.code === 'attempts_remaining') {
              setSkipProblem('This question can still be recorded. Reload this page to record it.');
              return;
            }
          }
          setSkipProblem('We could not move on just now. Check your connection and press Continue again.');
        })
        .finally(() => {
          skipping.current.delete(questionId);
        });
    },
    [token, markSkipped]
  );

  const onReopen = useCallback((questionId: string) => {
    setBackground((prev) => {
      const next = new Set(prev);
      next.delete(questionId);
      return next;
    });
    setReopenId(questionId);
  }, []);

  const allResolved = questions.every((q) => answered.has(q.id) || skipped.has(q.id));
  const finished = serverSaysDone || (allResolved && background.size === 0);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });
  useEffect(() => {
    if (finished) onDoneRef.current({ durations: { ...durations.current }, skipped: [...skipped] });
  }, [finished, skipped]);

  const canReopen = currentId === null || idleLike(statuses[currentId]);
  const finishing = currentId === null && background.size > 0;
  const currentIndex = currentId === null ? -1 : questions.findIndex((q) => q.id === currentId);
  const doneCount = answered.size + skipped.size;

  // The slot list: current + still uploading, in question order, keyed by question id.
  const visible = questions.filter((q) => q.id === currentId || background.has(q.id));

  return (
    <div data-testid={finishing ? 'vi-screen-finishing' : 'vi-screen-runner'} className="flex flex-col gap-4">
      {/* Header area: always the first child, so the slot list below never changes position. */}
      <div>
        {finishing ? (
          <div className="rounded-lg border border-border bg-card p-4 sm:p-5">
            <h1 className="text-lg font-semibold text-autumn-charcoal">Sending your answers</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Please keep this page open. It takes a moment, and you will see a message when everything has arrived.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <p data-testid="vi-question-counter" className="text-sm font-medium text-autumn-charcoal">
              Question {currentIndex + 1} of {questions.length}
            </p>
            <Progress
              value={Math.round((doneCount / Math.max(1, questions.length)) * 100)}
              aria-label={`${doneCount} of ${questions.length} questions answered`}
              className="h-1.5"
            />
          </div>
        )}
      </div>

      {skipProblem ? (
        <p role="alert" data-testid="vi-skip-problem" className="rounded-lg border border-border bg-card p-3 text-sm text-autumn-charcoal">
          {skipProblem}
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        {visible.map((q) => (
          <QuestionSlot
            key={q.id}
            question={q}
            number={questions.indexOf(q) + 1}
            total={questions.length}
            token={token}
            practice={false}
            progress={progressById.get(q.id)}
            allowAudioOnly={session.allowAudioOnly}
            audioOnly={audioOnly}
            lowBandwidth={lowBandwidth}
            env={env}
            background={background.has(q.id)}
            canReopen={canReopen}
            onSubmitted={onSubmitted}
            onStatus={onStatus}
            onFatal={onFatal}
            onUseAudioOnly={onUseAudioOnly}
            onSkip={onSkip}
            onReopen={onReopen}
            onLowBandwidth={onLowBandwidth}
          />
        ))}
      </div>
    </div>
  );
}
