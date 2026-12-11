// Video interviews (Wave 2): the one React file in the recorder,
// 04-recorder-spec.md §5. A thin wrapper over RecorderController: React owns
// nothing but the controller's lifetime and the re-render subscription.
//
// The hook owns the calls to viStartAnswer and viFinalizeAnswer (through the
// controller). No screen calls them directly, so no screen can spend an
// attempt on a failed upload: the only recovery the hook exposes after an
// upload failure is retryUpload(), which reissues the same attempt (A3).
//
// The token: held in memory for the life of the hook and passed only to the
// service wrappers, which send it as `Authorization: Bearer`. Never logged,
// never stored, never put in a URL.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefCallback } from 'react';
// From the token module, not videoInterviewService.ts: that one imports lib/firebase
// (getAuth), and the public /vi/:token flow must not load Firebase Auth.
import { viFinalizeAnswer, viGetSession, viStartAnswer } from '../../services/videoInterviewTokenApi';
import type { RecorderError } from './errors';
import {
  browserEnv,
  RecorderController,
  type RecorderApi,
  type RecorderEnv,
  type RecorderProgress,
  type RecorderResult,
  type RecorderSnapshot,
  type RecorderState,
  type SessionQuestion,
} from './recorder';

export interface UseRecorderOptions {
  question: SessionQuestion;
  audioOnly: boolean;
  lowBandwidth: boolean;
  onSubmitted: (result: RecorderResult) => void;
  /** The raw invite token from /vi/:token. Required unless `practice`. */
  token?: string;
  /** Practice question or the device-check test: local only, never uploaded, never scored. */
  practice?: boolean;
  /**
   * D-N1: the screen loaded viSession with this token. Defaults to true when
   * `progress` is given (progress only comes from viSession).
   */
  sessionEstablished?: boolean;
  /** viSession allowAudioOnly. Audio-only is offered only when true (default false). Read when the hook mounts. */
  allowAudioOnly?: boolean;
  /** This question's entry from viSession progress[] (attemptsUsed, pendingAttempt). */
  progress?: RecorderProgress;
  /** Tests only: a fake browser. */
  env?: RecorderEnv;
}

export interface UseRecorderResult {
  /** Switch on `state.status`; every variant is in RecorderState. */
  state: RecorderState;
  /**
   * Put on the preview <video>. A callback ref rather than a RefObject, so a
   * video element that mounts after the stream (or remounts) is attached
   * too; it also sets playsInline, muted and autoplay for iOS.
   */
  previewRef: RefCallback<HTMLVideoElement>;
  secondsLeft: number;
  uploadProgress: number;
  /** 0..1 */
  audioLevel: number;
  error: RecorderError | null;
  /** Begins the think countdown, then recording. */
  start(): void;
  /** "Start now" during the think countdown. */
  startNow(): void;
  stopEarly(): void;
  /** From 'review': finalize (practice: done). */
  keep(): void;
  /**
   * From 'review' (or an error whose recovery is 'retake'): back to 'ready', using an attempt.
   * From an error whose recovery is 'rerecord-low-bandwidth' (D-size): the same attempt, low bandwidth.
   */
  retake(): void;
  /** From an upload error: the same attempt again. Never uses an attempt. */
  retryUpload(): void;
  /** From a device error: ask for the camera and microphone again. */
  retryDevices(): void;
  /** When previewNeedsTap: call from a tap on the preview. */
  resumePreview(): void;
  attemptsLeft: number;
  offline: boolean;
  blurEvents: number;
  previewNeedsTap: boolean;
  mimeType: string | null;
  /** The profile in use; D-size can switch it on. */
  lowBandwidth: boolean;
}

function tokenApi(token: string): RecorderApi {
  return {
    startAnswer: (req) => viStartAnswer(token, req),
    finalizeAnswer: (req) => viFinalizeAnswer(token, req),
    session: () => viGetSession(token),
  };
}

function placeholderSnapshot(opts: UseRecorderOptions): RecorderSnapshot {
  const used = opts.progress?.attemptsUsed ?? 0;
  const pending = opts.progress?.pendingAttempt ?? null;
  return {
    state: { status: 'idle' },
    secondsLeft: opts.question.maxSeconds,
    uploadProgress: 0,
    audioLevel: 0,
    attemptsLeft: opts.practice
      ? opts.question.attemptsAllowed
      : Math.max(0, opts.question.attemptsAllowed - used + (pending !== null ? 1 : 0)),
    offline: false,
    blurEvents: 0,
    previewNeedsTap: false,
    mimeType: null,
    lowBandwidth: opts.lowBandwidth,
  };
}

const noopSubscribe = (): (() => void) => () => undefined;

export function useRecorder(opts: UseRecorderOptions): UseRecorderResult {
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });

  const placeholder = useRef<RecorderSnapshot | null>(null);
  if (placeholder.current === null) placeholder.current = placeholderSnapshot(opts);

  const [controller, setController] = useState<RecorderController | null>(null);
  const previewEl = useRef<HTMLVideoElement | null>(null);
  const practice = opts.practice ?? false;
  const token = opts.token ?? null;
  const env = opts.env;

  useEffect(() => {
    const o = latest.current;
    const created = new RecorderController(
      {
        question: o.question,
        audioOnly: o.audioOnly,
        lowBandwidth: o.lowBandwidth,
        practice,
        allowAudioOnly: o.allowAudioOnly ?? false,
        sessionEstablished: o.sessionEstablished ?? o.progress !== undefined,
        api: !practice && token ? tokenApi(token) : null,
        progress: o.progress,
        // Always the latest callback, without recreating the controller.
        onSubmitted: (result) => latest.current.onSubmitted(result),
      },
      env ?? browserEnv()
    );
    setController(created);
    created.attachPreview(previewEl.current);
    void created.acquire();
    // Unmount (or a new token): stop the recorder, abort the upload, stop
    // every track, close the AudioContext, remove every listener.
    return () => created.dispose();
  }, [token, practice, env]);

  const question = opts.question;
  const progress = opts.progress;
  useEffect(() => {
    controller?.setQuestion(question, progress);
  }, [controller, question, progress]);

  const { audioOnly, lowBandwidth } = opts;
  useEffect(() => {
    controller?.setMode({ audioOnly, lowBandwidth });
  }, [controller, audioOnly, lowBandwidth]);

  const getPlaceholder = useCallback((): RecorderSnapshot => placeholder.current as RecorderSnapshot, []);
  const snapshot = useSyncExternalStore(
    controller ? controller.subscribe : noopSubscribe,
    controller ? controller.getSnapshot : getPlaceholder
  );

  const previewRef = useCallback<RefCallback<HTMLVideoElement>>(
    (element) => {
      previewEl.current = element;
      controller?.attachPreview(element);
    },
    [controller]
  );

  const start = useCallback(() => controller?.start(), [controller]);
  const startNow = useCallback(() => controller?.startNow(), [controller]);
  const stopEarly = useCallback(() => controller?.stopEarly(), [controller]);
  const keep = useCallback(() => controller?.keep(), [controller]);
  const retake = useCallback(() => controller?.retake(), [controller]);
  const retryUpload = useCallback(() => controller?.retryUpload(), [controller]);
  const retryDevices = useCallback(() => controller?.retryDevices(), [controller]);
  const resumePreview = useCallback(() => controller?.resumePreview(), [controller]);

  const state = snapshot.state;
  return {
    state,
    previewRef,
    secondsLeft: snapshot.secondsLeft,
    uploadProgress: snapshot.uploadProgress,
    audioLevel: snapshot.audioLevel,
    error: state.status === 'error' ? state.error : null,
    start,
    startNow,
    stopEarly,
    keep,
    retake,
    retryUpload,
    retryDevices,
    resumePreview,
    attemptsLeft: snapshot.attemptsLeft,
    offline: snapshot.offline,
    blurEvents: snapshot.blurEvents,
    previewNeedsTap: snapshot.previewNeedsTap,
    mimeType: snapshot.mimeType,
    lowBandwidth: snapshot.lowBandwidth,
  };
}
