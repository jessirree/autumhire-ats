// Video interviews (Wave 3): the public candidate flow at /vi/:token.
//
// No Firebase Auth anywhere in this folder: the token alone authorises. It
// renders outside DashboardLayout and ProtectedRoute with its own minimal
// chrome (wordmark and job title). Owns the session fetch and the step machine:
//   loading -> landing -> device-check -> practice? -> runner -> complete
// plus the standalone status screens (invalid, expired, cancelled, error,
// replaced, unsupported).
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { browserEnv, isRecordingSupported, type RecorderError } from '../../../lib/videoRecorder';
import { ViApiError, viGetSession } from '../../../services/videoInterviewTokenApi';
import type { ViSessionResponse } from '../../../services/videoInterviewService';
import { Completion } from './Completion';
import { DeviceCheck } from './DeviceCheck';
import { withDevicePrefs } from './devicePrefs';
import { Landing } from './Landing';
import { Practice } from './Practice';
import { QuestionRunner, type RunnerOutcome } from './QuestionRunner';
import type { FatalKind } from './QuestionSlot';
import {
  CancelledScreen,
  ErrorScreen,
  ExpiredScreen,
  InvalidLinkScreen,
  LoadingScreen,
  ReplacedScreen,
} from './StatusScreens';
import { Unsupported } from './Unsupported';

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; session: ViSessionResponse }
  | { kind: 'invalid' }
  | { kind: 'expired' }
  | { kind: 'cancelled' }
  | { kind: 'already-submitted' }
  | { kind: 'error' };

type Step = 'landing' | 'device-check' | 'practice' | 'runner' | 'complete';

function classify(err: unknown): Load {
  if (err instanceof ViApiError) {
    if (err.status === 401 || err.code === 'unauthorized') return { kind: 'invalid' };
    if (err.status === 410 || err.code === 'expired') return { kind: 'expired' };
    if (err.code === 'cancelled') return { kind: 'cancelled' };
    if (err.code === 'already_submitted') return { kind: 'already-submitted' };
  }
  return { kind: 'error' };
}

/**
 * The page URL holds the raw token, so no Referer may leave it. While this
 * page is mounted a <meta name="referrer" content="no-referrer"> is in the
 * head; the previous state is restored on unmount.
 * Wave 5: the Vercel `Referrer-Policy: no-referrer` response header for /vi/*
 * is the belt to this meta's braces (it also covers the very first request).
 */
function useNoReferrer(): void {
  useEffect(() => {
    const existing = document.head.querySelector<HTMLMetaElement>('meta[name="referrer"]');
    const previous = existing ? existing.content : null;
    const meta = existing ?? document.createElement('meta');
    if (!existing) {
      meta.name = 'referrer';
      document.head.appendChild(meta);
    }
    meta.content = 'no-referrer';
    return () => {
      if (existing) existing.content = previous ?? '';
      else meta.remove();
    };
  }, []);
}

function Shell({ jobTitle, wide, children }: { jobTitle?: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-3 px-4 py-3">
          <span className="shrink-0 text-lg font-semibold text-autumn-primary">Autumhire</span>
          {jobTitle ? <span className="min-w-0 truncate text-sm text-muted-foreground">{jobTitle}</span> : null}
        </div>
      </header>
      <main className={wide ? 'mx-auto w-full max-w-4xl px-4 py-4 sm:py-8' : 'mx-auto w-full max-w-lg px-4 py-6 sm:py-10'}>{children}</main>
    </div>
  );
}

export function VideoInterviewPage() {
  const { token } = useParams<{ token: string }>();
  useNoReferrer();

  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<Step>('landing');
  const [fatal, setFatal] = useState<{ kind: FatalKind; error: RecorderError } | null>(null);
  const [outcome, setOutcome] = useState<RunnerOutcome>({ durations: {}, skipped: [] });

  // Device choices live here so the device check, the practice and every question use the same ones.
  const [baseEnv] = useState(() => browserEnv());
  const [audioOnly, setAudioOnly] = useState(false);
  const [lowBandwidth, setLowBandwidth] = useState(false);
  const [cameraId, setCameraId] = useState<string | null>(null);
  const [micId, setMicId] = useState<string | null>(null);
  const env = useMemo(() => withDevicePrefs(baseEnv, { cameraId, micId }), [baseEnv, cameraId, micId]);
  const supported = useMemo(() => isRecordingSupported(baseEnv.codecEnv) && baseEnv.getUserMedia !== null, [baseEnv]);

  useEffect(() => {
    if (!token) {
      setLoad({ kind: 'invalid' });
      return;
    }
    let alive = true;
    setLoad({ kind: 'loading' });
    viGetSession(token).then(
      (session) => {
        if (alive) setLoad({ kind: 'ready', session });
      },
      (err: unknown) => {
        if (alive) setLoad(classify(err));
      }
    );
    return () => {
      alive = false;
    };
  }, [token, attempt]);

  const onFatal = useCallback((kind: FatalKind, error: RecorderError) => setFatal({ kind, error }), []);
  const turnOnLowBandwidth = useCallback(() => setLowBandwidth(true), []);
  const onDone = useCallback((result: RunnerOutcome) => {
    setOutcome(result);
    setStep('complete');
  }, []);
  const switchToAudioOnly = useCallback(() => setAudioOnly(true), []);

  if (fatal) {
    return <Shell>{fatal.kind === 'replaced' ? <ReplacedScreen error={fatal.error} /> : <ExpiredScreen message={fatal.error.message} action={fatal.error.action} />}</Shell>;
  }

  switch (load.kind) {
    case 'loading':
      return (
        <Shell>
          <LoadingScreen />
        </Shell>
      );
    case 'invalid':
      return (
        <Shell>
          <InvalidLinkScreen />
        </Shell>
      );
    case 'expired':
      return (
        <Shell>
          <ExpiredScreen />
        </Shell>
      );
    case 'cancelled':
      return (
        <Shell>
          <CancelledScreen />
        </Shell>
      );
    case 'already-submitted':
      return (
        <Shell>
          <Completion companyName="" questions={[]} durations={{}} />
        </Shell>
      );
    case 'error':
      return (
        <Shell>
          <ErrorScreen onRetry={() => setAttempt((n) => n + 1)} />
        </Shell>
      );
    case 'ready':
      break;
    default: {
      const unreachable: never = load;
      return unreachable;
    }
  }

  const session = load.session;
  const questions = [...session.questions].sort((a, b) => a.order - b.order);
  const answeredCount = session.progress.filter((p) => p.answered).length;

  // A 200 can still carry a closed status; treat it like the matching error.
  switch (session.status) {
    case 'submitted':
      return (
        <Shell jobTitle={session.jobTitle}>
          <Completion companyName={session.companyName} questions={questions} durations={{}} />
        </Shell>
      );
    case 'expired':
      return (
        <Shell jobTitle={session.jobTitle}>
          <ExpiredScreen />
        </Shell>
      );
    case 'cancelled':
      return (
        <Shell jobTitle={session.jobTitle}>
          <CancelledScreen />
        </Shell>
      );
    case 'invited':
    case 'opened':
    case 'in-progress':
      break;
    default: {
      const unreachable: never = session.status;
      return unreachable;
    }
  }

  if (!supported) {
    return (
      <Shell jobTitle={session.jobTitle}>
        <Unsupported canUseAudioOnly={false} />
      </Shell>
    );
  }

  switch (step) {
    case 'landing':
      return (
        <Shell jobTitle={session.jobTitle}>
          <Landing session={session} answeredCount={answeredCount} onBegin={() => setStep('device-check')} />
        </Shell>
      );
    case 'device-check':
      return (
        <Shell jobTitle={session.jobTitle} wide>
          <DeviceCheck
            allowAudioOnly={session.allowAudioOnly}
            audioOnly={audioOnly}
            onAudioOnlyChange={setAudioOnly}
            lowBandwidth={lowBandwidth}
            onLowBandwidthChange={setLowBandwidth}
            env={env}
            cameraId={cameraId}
            micId={micId}
            onCameraChange={setCameraId}
            onMicChange={setMicId}
            onContinue={() => setStep(session.practiceEnabled && answeredCount === 0 ? 'practice' : 'runner')}
          />
        </Shell>
      );
    case 'practice':
      return (
        <Shell jobTitle={session.jobTitle} wide>
          <Practice
            allowAudioOnly={session.allowAudioOnly}
            audioOnly={audioOnly}
            lowBandwidth={lowBandwidth}
            env={env}
            onUseAudioOnly={switchToAudioOnly}
            onFinish={() => setStep('runner')}
          />
        </Shell>
      );
    case 'runner':
      return (
        <Shell jobTitle={session.jobTitle} wide>
          {token ? (
            <QuestionRunner
              token={token}
              session={session}
              env={env}
              audioOnly={audioOnly}
              lowBandwidth={lowBandwidth}
              onUseAudioOnly={switchToAudioOnly}
              onFatal={onFatal}
              onDone={onDone}
              onLowBandwidth={turnOnLowBandwidth}
            />
          ) : null}
        </Shell>
      );
    case 'complete':
      return (
        <Shell jobTitle={session.jobTitle}>
          <Completion companyName={session.companyName} questions={questions} durations={outcome.durations} skipped={outcome.skipped} />
        </Shell>
      );
    default: {
      const unreachable: never = step;
      return unreachable;
    }
  }
}
