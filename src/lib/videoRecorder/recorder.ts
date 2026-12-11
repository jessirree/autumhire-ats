// Video interviews (Wave 2): the recorder state machine and its controller,
// 04-recorder-spec.md §4. Framework-free: no React import here. useRecorder.ts
// is the only React file and is a thin wrapper over RecorderController.
//
// Order of an answer (the spec's states; see "WHY THIS ORDER" below):
//   idle -> requesting-permission -> ready -> countdown -> recording -> stopping
//        -> review   (retakes left: candidate decides; the upload keeps going)
//        -> uploading (waiting for the last bytes, then viFinalizeAnswer)
//        -> submitted
//   With no retakes left, stopping -> uploading directly (01-product-spec:
//   "if not: answer is submitted immediately on stop").
//
// WHY THIS ORDER (a deliberate reading of the spec): bytes stream to R2 from
// the first second of recording, so 'uploading' is the wait for the tail and
// the finalize call, not the whole upload. Putting 'review' before it lets
// the candidate watch their answer while the tail uploads (05-ui-spec §1.4,
// slow-3G criterion in 06 C) instead of staring at a progress bar first.
//
// Only `import type` from the service module: the controller receives the
// endpoint calls as `RecorderApi`, so these tests never load Firebase.
import type {
  ViFinalizeAnswerRequest,
  ViFinalizeAnswerResponse,
  ViSessionQuestion,
  ViSessionResponse,
  ViStartAnswerRequest,
  ViStartAnswerResponse,
} from '../../services/videoInterviewService';
import { maxUploadBytes } from '../videoInterviewPolicy';
import { browserCodecEnv, isRecordingSupported, negotiate, type CodecEnv } from './codec';
import {
  acquireStream,
  mapGetUserMediaError,
  profileFor,
  readNetworkInformation,
  recorderOptions,
  type CaptureProfile,
  type GetUserMedia,
} from './constraints';
import { isUploadError, isViApiError, recorderError, toRecorderErrorForLink, UploadError, type RecorderError } from './errors';
import {
  browserNetworkMonitor,
  chooseMultipart,
  createUploadDriver,
  defaultDriverDeps,
  withRetry,
  type DriverDeps,
  type UploadDriver,
} from './uploadDriver';

export type SessionQuestion = ViSessionQuestion;

/** MediaRecorder timeslice. See beginRecording() for why it is never omitted. */
export const TIMESLICE_MS = 1000;
/** After the 'stop' event, how long to wait for a final 'dataavailable' that some engines deliver late. */
export const FINAL_CHUNK_GRACE_MS = 2000;
/** Audio meter repaint interval: smooth enough for the eye, far fewer renders than 60 fps. */
const LEVEL_INTERVAL_MS = 66;
/** Slack on top of the server's timing rule (AC-7) before a finalize is sent. */
export const TIMING_MARGIN_MS = 1000;
const LEAVE_WARNING = 'Your answer is still being recorded or uploaded. If you leave now it will be lost.';

// ── State machine ────────────────────────────────────────────────────

export type UploadPhase = 'upload' | 'finalize';

export type RecorderState =
  | { status: 'idle' }
  | { status: 'requesting-permission' }
  /** Stream live, previewing. */
  | { status: 'ready' }
  /** Think timer running. `endsAt` is on the controller clock (performance.now()). */
  | { status: 'countdown'; endsAt: number }
  /** `attempt` is null until viStartAnswer answers (recording does not wait for it). */
  | { status: 'recording'; attempt: number | null; endsAt: number }
  /** recorder.stop() called, waiting for the final dataavailable. */
  | { status: 'stopping' }
  /** Retake available, candidate deciding. `playbackUrl` is a local blob: URL of this take. */
  | { status: 'review'; attempt: number | null; durationSec: number; playbackUrl: string; mimeType: string }
  | { status: 'uploading'; attempt: number | null; phase: UploadPhase }
  /** attempt 0 = a practice answer (never uploaded). */
  | { status: 'submitted'; attempt: number; durationSec: number }
  | { status: 'error'; error: RecorderError };

export type RecorderStatus = RecorderState['status'];

export type RecorderEvent =
  | { type: 'ACQUIRE' }
  | { type: 'ACQUIRED' }
  | { type: 'START'; endsAt: number }
  | { type: 'RECORD'; attempt: number | null; endsAt: number }
  | { type: 'ATTEMPT_ISSUED'; attempt: number }
  | { type: 'STOP' }
  | { type: 'REVIEW'; attempt: number | null; durationSec: number; playbackUrl: string; mimeType: string }
  | { type: 'UPLOAD'; attempt: number | null; phase: UploadPhase }
  | { type: 'FINALIZED'; attempt: number; durationSec: number }
  | { type: 'RETAKE'; mediaLive: boolean }
  | { type: 'RESET'; mediaLive: boolean }
  | { type: 'FAIL'; error: RecorderError };

export function assertNever(value: never): never {
  throw new Error(`Unhandled recorder state: ${JSON.stringify(value)}`);
}

/**
 * The legal transitions, as a pure function: the next state, or null when
 * the event is not legal in this state (the controller ignores it).
 *
 * The switch has one case per state and its `default` is a `never` check, not
 * a fallback: adding a state to RecorderState without handling it here is a
 * compile error (TS2345), which is how TypeScript proves exhaustiveness.
 */
export function transition(state: RecorderState, event: RecorderEvent): RecorderState | null {
  // RESET (a new question, or teardown of a take) is legal from anywhere.
  if (event.type === 'RESET') return event.mediaLive ? { status: 'ready' } : { status: 'idle' };
  switch (state.status) {
    case 'idle':
      if (event.type === 'ACQUIRE') return { status: 'requesting-permission' };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    case 'requesting-permission':
      if (event.type === 'ACQUIRED') return { status: 'ready' };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    case 'ready':
      if (event.type === 'START') return { status: 'countdown', endsAt: event.endsAt };
      if (event.type === 'RECORD') return { status: 'recording', attempt: event.attempt, endsAt: event.endsAt };
      if (event.type === 'ACQUIRE') return { status: 'requesting-permission' };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    case 'countdown':
      if (event.type === 'RECORD') return { status: 'recording', attempt: event.attempt, endsAt: event.endsAt };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    case 'recording':
      if (event.type === 'ATTEMPT_ISSUED') return { ...state, attempt: event.attempt };
      if (event.type === 'STOP') return { status: 'stopping' };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    case 'stopping':
      if (event.type === 'REVIEW') {
        return { status: 'review', attempt: event.attempt, durationSec: event.durationSec, playbackUrl: event.playbackUrl, mimeType: event.mimeType };
      }
      if (event.type === 'UPLOAD') return { status: 'uploading', attempt: event.attempt, phase: event.phase };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    case 'review':
      if (event.type === 'ATTEMPT_ISSUED') return { ...state, attempt: event.attempt };
      if (event.type === 'UPLOAD') return { status: 'uploading', attempt: event.attempt, phase: event.phase };
      // Practice: keep goes straight to submitted, nothing is uploaded.
      if (event.type === 'FINALIZED') return { status: 'submitted', attempt: event.attempt, durationSec: event.durationSec };
      if (event.type === 'RETAKE') return event.mediaLive ? { status: 'ready' } : { status: 'idle' };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    case 'uploading':
      if (event.type === 'ATTEMPT_ISSUED') return { ...state, attempt: event.attempt };
      if (event.type === 'UPLOAD') return { status: 'uploading', attempt: event.attempt, phase: event.phase };
      if (event.type === 'FINALIZED') return { status: 'submitted', attempt: event.attempt, durationSec: event.durationSec };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    case 'submitted':
      // Terminal for this question; only RESET (handled above) leaves it.
      return null;
    case 'error':
      // retryUpload(): A3, the SAME attempt. There is deliberately no edge
      // from 'error' to 'countdown' or 'recording': a failed upload cannot
      // turn into a fresh attempt from here.
      if (event.type === 'UPLOAD') return { status: 'uploading', attempt: event.attempt, phase: event.phase };
      if (event.type === 'ACQUIRE') return { status: 'requesting-permission' };
      if (event.type === 'RETAKE') return event.mediaLive ? { status: 'ready' } : { status: 'idle' };
      if (event.type === 'FAIL') return { status: 'error', error: event.error };
      return null;
    default:
      return assertNever(state);
  }
}

/** States in which leaving the page loses work, so beforeunload is armed. */
export function guardsUnload(state: RecorderState, practice: boolean): boolean {
  switch (state.status) {
    case 'recording':
    case 'stopping':
    case 'uploading':
      return true;
    case 'review':
      // Beyond the spec's three: the take exists only in this tab's memory.
      return !practice;
    case 'idle':
    case 'requesting-permission':
    case 'ready':
    case 'countdown':
    case 'submitted':
    case 'error':
      return false;
    default:
      return assertNever(state);
  }
}

// ── Environment (everything the browser provides, injectable for tests) ──

export interface RecorderApi {
  startAnswer(req: ViStartAnswerRequest): Promise<ViStartAnswerResponse>;
  finalizeAnswer(req: ViFinalizeAnswerRequest): Promise<ViFinalizeAnswerResponse>;
  /** viSession: read-only reconciliation after a lost response. */
  session(): Promise<ViSessionResponse>;
}

export interface RecorderEnv {
  codecEnv: CodecEnv;
  getUserMedia: GetUserMedia | null;
  createMediaRecorder(stream: MediaStream, options: MediaRecorderOptions): MediaRecorder;
  /** Null when the platform has none, or refuses another (the meter is then flat; recording is unaffected). */
  createAudioContext(): AudioContext | null;
  now(): number;
  requestFrame(callback: () => void): number;
  cancelFrame(handle: number): void;
  windowTarget: EventTarget | null;
  documentTarget: (EventTarget & { readonly visibilityState: DocumentVisibilityState }) | null;
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
  driverDeps: DriverDeps;
  effectiveType(): string | null;
  userAgent: string;
}

type AudioContextCtor = new () => AudioContext;

export function browserEnv(): RecorderEnv {
  const network = browserNetworkMonitor();
  const hasWindow = typeof window !== 'undefined';
  return {
    codecEnv: browserCodecEnv(),
    getUserMedia:
      typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'
        ? (constraints) => navigator.mediaDevices.getUserMedia(constraints) // bound: an unbound call throws Illegal invocation
        : null,
    createMediaRecorder: (stream, options) => new MediaRecorder(stream, options),
    createAudioContext: () => {
      if (!hasWindow) return null;
      // BROWSER ASSUMPTION: Safari before 14.1 only has the prefixed constructor.
      const Ctor: AudioContextCtor | undefined =
        window.AudioContext ?? (window as Window & { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        return new Ctor();
      } catch {
        // Chrome throws once too many contexts are open (the leak §4.8
        // warns about). The meter is decorative: recording carries on and
        // the level reads 0. Every context we open is closed in releaseMedia().
        return null;
      }
    },
    now: () => performance.now(),
    requestFrame: (callback) => (hasWindow ? window.requestAnimationFrame(() => callback()) : 0),
    cancelFrame: (handle) => {
      if (hasWindow) window.cancelAnimationFrame(handle);
    },
    windowTarget: hasWindow ? window : null,
    documentTarget: typeof document === 'undefined' ? null : document,
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    driverDeps: defaultDriverDeps(network),
    effectiveType: () => readNetworkInformation()?.effectiveType ?? null,
    userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
  };
}

// ── Controller ───────────────────────────────────────────────────────

export interface RecorderProgress {
  /** viSession progress[].attemptsUsed: the highest attempt the server has issued for this question. */
  attemptsUsed: number;
  /** viSession progress[].pendingAttempt (AC-5): issued, never finalized, still retryable under A3. */
  pendingAttempt: number | null;
}

export interface RecorderResult {
  durationSec: number;
  /** The attempt that was kept; 0 for practice. */
  attempt: number;
  /** From viFinalizeAnswer; null for practice or when the result was confirmed through viSession. */
  allAnswered: boolean | null;
}

export interface RecorderOptions {
  question: SessionQuestion;
  audioOnly: boolean;
  lowBandwidth: boolean;
  /** Practice and the device-check test recording: local only, never uploaded, unlimited retakes. */
  practice: boolean;
  /**
   * The kit's allowAudioOnly (viSession). Audio-only is offered as a way
   * out (no camera, no video codec) only when this is true. Default false.
   */
  allowAudioOnly?: boolean;
  /** Required unless practice. */
  api: RecorderApi | null;
  progress?: RecorderProgress;
  onSubmitted(result: RecorderResult): void;
  /**
   * D-N1: the screen already loaded viSession with this token (it has the
   * questions and progress). A later 401 then means the link was replaced.
   * Any successful token call by the recorder also establishes it.
   */
  sessionEstablished?: boolean;
}

export interface RecorderSnapshot {
  state: RecorderState;
  /** Whole seconds left in the countdown or the recording. */
  secondsLeft: number;
  /** 0..1 */
  uploadProgress: number;
  /** 0..1 */
  audioLevel: number;
  /** Recordings the candidate can still start for this question, counting one in progress as used. */
  attemptsLeft: number;
  /** navigator.onLine is false: network calls are paused, not failing. */
  offline: boolean;
  /** Focus losses during the current recording. */
  blurEvents: number;
  /** The muted preview could not autoplay; a tap calling resumePreview() fixes it. */
  previewNeedsTap: boolean;
  /** The negotiated type for the current take, if any. */
  mimeType: string | null;
  /** The profile in use. D-size can switch it on (rerecord-low-bandwidth); the UI's toggle should follow it. */
  lowBandwidth: boolean;
}

interface LiveMedia {
  stream: MediaStream;
  profile: CaptureProfile;
  audioContext: AudioContext | null;
  source: MediaStreamAudioSourceNode | null;
  analyser: AnalyserNode | null;
  levels: Uint8Array<ArrayBuffer> | null;
  ended: boolean;
}

type UploadResult = { sizeBytes: number; parts?: { partNumber: number; etag: string }[] };
type FinalizeOutcome = { allAnswered: boolean | null };

/** One recording and everything needed to land it: the chunks are held until finalize succeeds (review playback and A3 re-upload). */
class Take {
  readonly chunks: Blob[] = [];
  bytes = 0;
  firstChunkAt: number | null = null;
  lastChunkAt: number | null = null;
  durationSec = 0;
  blurEvents = 0;

  /** Server attempt; null until viStartAnswer answers. */
  attempt: number | null = null;
  start: ViStartAnswerResponse | null = null;
  beginPromise: Promise<void> | null = null;
  beginError: unknown = null;
  driver: UploadDriver | null = null;
  finishPromise: Promise<void> | null = null;
  uploadResult: UploadResult | null = null;
  uploadFailure: unknown = null;
  lastFailure: unknown = null;
  forceSinglePut = false;
  /** True for retryUpload(): a reissue of an attempt that already has a recording. */
  isUploadRetry = false;
  /** A fresh viStartAnswer failed without an answer: it may have issued an attempt we never heard about. */
  mayHaveOrphan = false;
  /** A viFinalizeAnswer for this take has been sent at least once: any later finalize checks viSession first. */
  finalizeSent = false;
  /**
   * Controller clock when the FIRST viStartAnswer reply for this take
   * arrived. The server stamped startedAt before replying, and an A3 retry
   * keeps that startedAt, so this is never reset.
   */
  issuedAt: number | null = null;
  /** One silent retry after a 400 tampered (audit #3). */
  timingRetried = false;
  /** D-size: the recording went past maxUploadBytes; nothing more is kept or sent. */
  oversize = false;
  /** D-size: a same-attempt re-record. A 409 on its reuse must never turn silently into a fresh attempt. */
  noFreshFallback = false;

  stopRequested = false;
  finalChunkSeen = false;
  recordingDone = false;
  discarded = false;
  /** If this take is abandoned with nothing recorded, offer its attempt again (A3) rather than spend a new one. */
  reuseIfIssued = false;
  playbackUrl: string | null = null;
  onChunkAfterStop: (() => void) | null = null;
  onRecorderStopped: (() => void) | null = null;

  constructor(
    readonly mimeType: string,
    readonly profile: CaptureProfile,
    readonly lowBandwidth: boolean,
    /** A3: reissue this attempt instead of taking a fresh one (null = fresh). */
    public retryOf: number | null,
    /** The attempt number this take is expected to get. */
    public expectedAttempt: number
  ) {}
}

/** Transient token-endpoint failures, retried with backoff: no response, 5xx, CompleteMultipartUpload failed, rate limited. */
export function isTransientApiFailure(err: unknown): boolean {
  if (!isViApiError(err)) return false;
  return err.status === 0 || err.code === 'server_error' || err.code === 'complete_failed' || err.code === 'rate_limited';
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown';
}

const ACTIVE_STATUSES: readonly RecorderStatus[] = ['countdown', 'recording', 'stopping', 'review', 'uploading'];

export class RecorderController {
  private state: RecorderState = { status: 'idle' };
  private snapshot: RecorderSnapshot;
  private readonly listeners = new Set<() => void>();
  private opts: RecorderOptions;
  private readonly env: RecorderEnv;

  private media: LiveMedia | null = null;
  private take: Take | null = null;
  private recorder: MediaRecorder | null = null;
  private attemptsUsed: number;
  private pendingAttempt: number | null;

  private disposed = false;
  private acquireSeq = 0;
  private thinkTimer: ReturnType<typeof setTimeout> | null = null;
  private capTimer: ReturnType<typeof setTimeout> | null = null;
  private frame: number | null = null;
  private secondsLeft: number;
  private audioLevel = 0;
  private lastLevelAt = Number.NEGATIVE_INFINITY;
  private uploadProgress = 0;
  private offline: boolean;
  private away = false;
  private previewEl: HTMLVideoElement | null = null;
  private previewNeedsTap = false;
  private unloadArmed = false;
  private readonly unsubscribers: Array<() => void> = [];

  /** D-N1: the token has worked in this tab (see RecorderOptions.sessionEstablished). */
  private sessionEstablished: boolean;
  /** D-size: the one same-attempt, low-bandwidth re-record for this question has been offered. */
  private oversizeRerecordOffered = false;
  /** D-size: the next take is that re-record (set by retake(), consumed by start()). */
  private nextTakeIsRerecord = false;

  constructor(options: RecorderOptions, env: RecorderEnv) {
    this.sessionEstablished = options.sessionEstablished ?? false;
    this.opts = { ...options, api: options.api ? this.trackLink(options.api) : null };
    this.env = env;
    this.attemptsUsed = options.progress?.attemptsUsed ?? 0;
    this.pendingAttempt = options.progress?.pendingAttempt ?? null;
    this.secondsLeft = options.question.maxSeconds;
    this.offline = !env.driverDeps.network.isOnline();
    this.snapshot = this.buildSnapshot();
    this.installListeners();
  }

  // ── Store interface (useSyncExternalStore) ──

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): RecorderSnapshot => this.snapshot;

  get isDisposed(): boolean {
    return this.disposed;
  }

  // ── Public commands ──

  /** Opens the camera and microphone (or the microphone alone). Safe to call again after an error. */
  async acquire(): Promise<void> {
    if (this.disposed) return;
    // Only where ACQUIRE is a legal edge (idle, ready, error): never from
    // 'submitted' or mid-take, which would open a camera nothing will use.
    if (!transition(this.state, { type: 'ACQUIRE' })) return;
    const { audioOnly } = this.opts;
    const codecEnv = this.env.codecEnv;
    if (!isRecordingSupported(codecEnv) || !this.env.getUserMedia) {
      this.fail(recorderError('unsupported_browser', 'no_media_recorder'));
      return;
    }
    // Audit #6: offered only when the kit allows it and this browser can record audio.
    const canUseAudioOnly = (this.opts.allowAudioOnly ?? false) && !audioOnly && negotiate(true, codecEnv) !== null;
    if (!negotiate(audioOnly, codecEnv)) {
      this.fail(recorderError('unsupported_browser', audioOnly ? 'no_audio_codec' : 'no_video_codec', { canUseAudioOnly }));
      return;
    }
    // WHY release first: iOS Safari ends the previous stream's tracks when a
    // second getUserMedia starts, and two open cameras is never wanted.
    this.releaseMedia();
    this.dispatch({ type: 'ACQUIRE' });
    const seq = ++this.acquireSeq;
    const profile = profileFor(this.opts);
    let stream: MediaStream;
    try {
      stream = await acquireStream(profile, this.env.getUserMedia);
    } catch (err) {
      if (seq !== this.acquireSeq || this.disposed || this.state.status !== 'requesting-permission') return;
      this.fail(mapGetUserMediaError(err, audioOnly, canUseAudioOnly));
      return;
    }
    if (seq !== this.acquireSeq || this.disposed || this.state.status !== 'requesting-permission') {
      // WHY: the candidate left (or changed mode) while the permission
      // prompt was open. Nothing holds this late stream, so it is stopped
      // here or the camera light stays on after the page has moved on.
      stopStream(stream);
      return;
    }
    this.media = this.openMedia(stream, profile);
    this.attachPreviewStream();
    this.dispatch({ type: 'ACQUIRED' });
  }

  /** ready -> countdown (or straight to recording when thinkSeconds is 0). Call from the tap handler. */
  start(): void {
    if (this.disposed || this.state.status !== 'ready' || !this.media) return;
    const { practice, audioOnly, lowBandwidth, question } = this.opts;
    if (!practice && !this.opts.api) {
      this.fail(recorderError('expired', 'no_token'));
      return;
    }
    if (!practice && this.attemptsLeft() <= 0) {
      this.fail(recorderError('attempts_exhausted', 'client_count'));
      return;
    }
    const codec = negotiate(audioOnly, this.env.codecEnv);
    if (!codec) {
      this.fail(recorderError('unsupported_browser', 'no_codec_at_start'));
      return;
    }
    // BROWSER ASSUMPTION (iOS Safari): an AudioContext created outside a
    // user gesture starts 'suspended'. start() runs inside the tap, so resume
    // here keeps the level meter alive. A refusal only flattens the meter.
    const context = this.media.audioContext;
    if (context && context.state === 'suspended') void context.resume().catch(() => undefined);

    const retryOf = practice ? null : this.pendingAttempt;
    const expected = retryOf ?? this.attemptsUsed + 1;
    const take = new Take(codec.mimeType, this.media.profile, lowBandwidth, retryOf, expected);
    take.noFreshFallback = this.nextTakeIsRerecord && retryOf !== null;
    this.nextTakeIsRerecord = false;
    this.pendingAttempt = null;
    this.attemptsUsed = Math.max(this.attemptsUsed, expected);
    this.take = take;
    this.away = false;
    // The attempt is requested when the think timer starts (the candidate
    // now sees the question), in parallel with the countdown, so the
    // network round trip is hidden in think time. Recording never waits on it.
    if (!practice) void this.beginTake(take, retryOf);

    const thinkMs = Math.max(0, question.thinkSeconds) * 1000;
    if (thinkMs > 0) {
      this.dispatch({ type: 'START', endsAt: this.env.now() + thinkMs });
      this.thinkTimer = setTimeout(() => {
        this.thinkTimer = null;
        this.beginRecording(take);
      }, thinkMs);
    } else {
      this.beginRecording(take);
    }
  }

  /** "Start now" during the think phase. */
  startNow(): void {
    if (this.state.status !== 'countdown' || !this.take) return;
    this.beginRecording(this.take);
  }

  /** Manual stop while recording. */
  stopEarly(): void {
    void this.stopRecording();
  }

  /** review -> uploading -> submitted (practice: review -> submitted). */
  keep(): void {
    const take = this.take;
    if (this.state.status !== 'review' || !take) return;
    if (this.opts.practice) {
      const durationSec = take.durationSec;
      this.discardTake(take);
      this.take = null;
      this.dispatch({ type: 'FINALIZED', attempt: 0, durationSec });
      this.releaseMedia(); // completion: camera off (§4.6)
      this.opts.onSubmitted({ durationSec, attempt: 0, allAnswered: null });
      return;
    }
    void this.completeTake(take);
  }

  /**
   * review -> ready, spending a new attempt on the next recording. Also
   * offered from 'error' only when the error's recovery is 'retake' (the
   * server refused to reissue the attempt, A3). Never available after an
   * ordinary upload failure: that path is retryUpload(), the same attempt.
   */
  retake(): void {
    const s = this.state;
    const rerecord = s.status === 'error' && s.error.recovery === 'rerecord-low-bandwidth';
    const allowed = s.status === 'review' || (s.status === 'error' && s.error.recovery === 'retake') || rerecord;
    if (!allowed || this.disposed) return;
    if (!this.opts.practice && this.attemptsLeft() <= 0) return;
    if (this.take) this.discardTake(this.take);
    this.take = null;
    if (rerecord) {
      // D-size: the same attempt again (pendingAttempt was set when the
      // oversize take was abandoned), on the low-bandwidth profile.
      this.opts = { ...this.opts, lowBandwidth: true };
      this.nextTakeIsRerecord = true;
    }
    if (this.mediaUsable()) this.dispatch({ type: 'RETAKE', mediaLive: true });
    else void this.acquireFrom('RETAKE');
  }

  /**
   * After an upload or finalize failure: A3. Re-uploads the recording this
   * tab still holds under the SAME attempt number (viStartAnswer with
   * retryOfAttempt), or retries only the finalize when the bytes are already
   * in R2. Never requests a fresh attempt, so a failed upload cannot cost one.
   */
  retryUpload(): void {
    const s = this.state;
    const take = this.take;
    if (s.status !== 'error' || s.error.recovery !== 'retry-upload' || !take || !take.recordingDone || this.opts.practice) return;
    const last = take.lastFailure;
    // Audit #5: repeat only the finalize when the bytes are in R2 and the
    // last finalize never got an answer (no response, 5xx, rate limited).
    // Any permanent refusal (invalid_request from a stale uploadId after
    // another tab reissued the attempt, complete_failed after its automatic
    // retries, upload_missing, tampered) would fail the same way forever, so
    // the recording is re-uploaded instead: viStartAnswer with
    // retryOfAttempt, the same attempt, never a fresh one.
    const finalizeOnly =
      take.start !== null &&
      take.uploadResult !== null &&
      isViApiError(last) &&
      (last.status === 0 || last.code === 'server_error' || last.code === 'rate_limited');
    if (!finalizeOnly) {
      void take.driver?.abort();
      take.driver = null;
      take.finishPromise = null;
      take.uploadResult = null;
      take.uploadFailure = null;
      // The attempt this recording belongs to. Unknown only when
      // viStartAnswer never answered; then issueAttempt() reconciles
      // through viSession before taking a fresh one.
      take.retryOf = take.attempt ?? take.retryOf;
      take.start = null;
      take.beginPromise = null;
      take.beginError = null;
      take.isUploadRetry = take.retryOf !== null;
    }
    void this.completeTake(take);
  }

  /** After a device error (unblocked permission, closed Zoom): ask again. */
  retryDevices(): void {
    const s = this.state;
    if (s.status !== 'error' && s.status !== 'idle') return;
    if (s.status === 'error' && s.error.recovery === 'retry-upload') return; // keep the held recording
    if (s.status === 'error' && s.error.recovery === 'use-new-link') return; // D-N1: nothing here recovers a replaced link
    if (this.take) this.discardTake(this.take);
    this.take = null;
    void this.acquire();
  }

  /** Audio-only and low-bandwidth toggles. Applied now when nothing is in progress, else at the next ready. */
  setMode(mode: { audioOnly: boolean; lowBandwidth: boolean }): void {
    const changed = mode.audioOnly !== this.opts.audioOnly || mode.lowBandwidth !== this.opts.lowBandwidth;
    this.opts = { ...this.opts, audioOnly: mode.audioOnly, lowBandwidth: mode.lowBandwidth };
    if (!changed || this.disposed) return;
    const s = this.state;
    const deviceError =
      s.status === 'error' &&
      (s.error.code === 'no_camera' || s.error.code === 'device_busy' || s.error.code === 'permission_denied' || s.error.code === 'unsupported_browser');
    if (s.status === 'idle' || s.status === 'ready' || deviceError) {
      if (deviceError && this.take) {
        this.discardTake(this.take);
        this.take = null;
      }
      void this.acquire();
    }
  }

  /** The runner moved to another question. A take in flight is dropped; its attempt stays pending on the server (A3 brings it back). */
  setQuestion(question: SessionQuestion, progress?: RecorderProgress): void {
    if (this.disposed) return;
    if (question.id === this.opts.question.id) {
      this.opts = { ...this.opts, question };
      return;
    }
    if (this.take) this.discardTake(this.take);
    this.take = null;
    this.opts = { ...this.opts, question };
    this.attemptsUsed = progress?.attemptsUsed ?? 0;
    this.pendingAttempt = progress?.pendingAttempt ?? null;
    this.secondsLeft = question.maxSeconds;
    this.uploadProgress = 0;
    this.oversizeRerecordOffered = false;
    this.nextTakeIsRerecord = false;
    if (this.mediaUsable()) this.dispatch({ type: 'RESET', mediaLive: true });
    else void this.acquireFrom('RESET');
  }

  setOnSubmitted(onSubmitted: RecorderOptions['onSubmitted']): void {
    this.opts = { ...this.opts, onSubmitted };
  }

  /** The preview <video>. Re-callable; null detaches. */
  attachPreview(element: HTMLVideoElement | null): void {
    const previous = this.previewEl;
    if (previous && previous !== element && this.media && previous.srcObject === this.media.stream) previous.srcObject = null;
    this.previewEl = element;
    this.attachPreviewStream();
  }

  /** From a tap, when previewNeedsTap is true. */
  resumePreview(): void {
    this.attachPreviewStream();
  }

  /**
   * Unmount, navigation away, or the end of the flow. Stops the recorder,
   * aborts the upload, stops every track, closes the AudioContext, removes
   * every listener. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.acquireSeq += 1; // a getUserMedia still pending stops its stream on arrival
    if (this.take) this.discardTake(this.take);
    this.take = null;
    this.clearTimers();
    if (this.frame !== null) {
      this.env.cancelFrame(this.frame);
      this.frame = null;
    }
    this.releaseMedia();
    if (this.previewEl) {
      this.previewEl.srcObject = null;
      this.previewEl = null;
    }
    this.setUnloadGuard(false);
    for (const off of this.unsubscribers.splice(0)) off();
    this.listeners.clear();
  }

  // ── Recording ──

  private beginRecording(take: Take): void {
    if (this.disposed || take !== this.take) return;
    const status = this.state.status;
    if (status !== 'countdown' && status !== 'ready') return;
    if (this.thinkTimer !== null) {
      clearTimeout(this.thinkTimer);
      this.thinkTimer = null;
    }
    const media = this.media;
    if (!media || media.ended) {
      this.abandonTake(take);
      this.fail(recorderError('device_busy', 'stream_ended'));
      return;
    }
    let recorder: MediaRecorder;
    try {
      recorder = this.env.createMediaRecorder(media.stream, recorderOptions(take.mimeType, take.profile));
    } catch (err) {
      this.abandonTake(take);
      this.fail(recorderError('unsupported_browser', `recorder_${errorName(err)}`));
      return;
    }
    recorder.addEventListener('dataavailable', (event: BlobEvent) => this.onChunk(take, event.data));
    recorder.addEventListener('stop', () => this.onRecorderStop(take));
    // Per spec the engine stops itself after 'error' (and fires stop);
    // stopping here too covers engines that do not.
    recorder.addEventListener('error', () => {
      void this.stopRecording();
    });
    this.recorder = recorder;
    try {
      // WHY start(1000), never bare start(): a 1-second timeslice hands the
      // upload driver a chunk every second, so parts stream to R2 while the
      // candidate is still talking and memory inside MediaRecorder stays
      // flat. Bare start() buffers the whole answer in the recorder and emits
      // one blob at stop: nothing to stream, and a drop loses everything.
      recorder.start(TIMESLICE_MS);
    } catch (err) {
      this.recorder = null;
      this.abandonTake(take);
      this.fail(recorderError('device_busy', `start_${errorName(err)}`));
      return;
    }
    const maxMs = this.opts.question.maxSeconds * 1000;
    this.dispatch({ type: 'RECORD', attempt: take.attempt, endsAt: this.env.now() + maxMs });
    // WHY a setTimeout for the hard cap and rAF only for the display: rAF
    // stops in a background tab, a timer keeps firing, so the cap holds even
    // when the candidate switches away. Cleared on a manual stop.
    this.capTimer = setTimeout(() => {
      this.capTimer = null;
      void this.stopRecording();
    }, maxMs);
  }

  private onChunk(take: Take, blob: Blob): void {
    if (take.discarded) return;
    if (take.stopRequested) take.finalChunkSeen = true;
    if (blob.size > 0 && !take.oversize && !this.opts.practice && take.bytes + blob.size > this.uploadCap()) {
      // D-size: this chunk would take the answer past what the server
      // accepts (maxUploadBytes, ~2x the standard bitrate: an engine that
      // ignores videoBitsPerSecond). Keep nothing more, stop sending parts
      // and stop recording now, rather than upload bytes the server deletes.
      take.oversize = true;
      const driver = take.driver;
      take.driver = null;
      void driver?.abort();
      void this.stopRecording();
    }
    if (blob.size > 0 && !take.oversize) {
      const t = this.env.now();
      if (take.firstChunkAt === null) take.firstChunkAt = t;
      take.lastChunkAt = t;
      take.chunks.push(blob);
      take.bytes += blob.size;
      if (take.driver) this.feed(take, take.driver, blob);
    }
    take.onChunkAfterStop?.();
  }

  private feed(take: Take, driver: UploadDriver, blob: Blob): void {
    // Not silent: the failure is kept on the take and surfaced as a typed
    // error when the answer is kept (or immediately, if it is the last attempt).
    driver.push(blob).catch((err: unknown) => {
      if (take.driver === driver && take.uploadFailure === null) take.uploadFailure = err;
    });
  }

  private onRecorderStop(take: Take): void {
    if (take.onRecorderStopped) {
      take.onRecorderStopped();
      return;
    }
    // Stopped by itself: the track ended (camera unplugged, OS revoked it,
    // an iOS call). Keep what was recorded and carry on as a manual stop.
    if (take === this.take && this.state.status === 'recording') void this.stopRecording();
  }

  private async stopRecording(): Promise<void> {
    const take = this.take;
    const recorder = this.recorder;
    if (!take || !recorder || this.state.status !== 'recording') return;
    if (this.capTimer !== null) {
      clearTimeout(this.capTimer);
      this.capTimer = null;
    }
    take.stopRequested = true;
    this.dispatch({ type: 'STOP' });
    await this.waitForFinalChunk(take, recorder);
    if (this.disposed || take !== this.take || take.discarded) return;
    this.recorder = null;
    this.afterRecording(take);
  }

  /**
   * WHY NOT the 'stop' event alone: the final 'dataavailable' (the last
   * partial second) can be delivered AFTER 'stop' in some engines. Resolving
   * on 'stop' would cut the tail off every answer. So this resolves once
   * BOTH have happened, then yields one macrotask so a dataavailable already
   * queued behind 'stop' lands first. If an engine never sends a final chunk,
   * a grace timer ends the wait.
   */
  private waitForFinalChunk(take: Take, recorder: MediaRecorder): Promise<void> {
    return new Promise<void>((resolve) => {
      let stopped = false;
      let settled = false;
      let grace: ReturnType<typeof setTimeout> | null = null;
      const settle = () => {
        if (settled) return;
        settled = true;
        if (grace !== null) clearTimeout(grace);
        take.onChunkAfterStop = null;
        take.onRecorderStopped = null;
        setTimeout(resolve, 0);
      };
      const check = () => {
        if (stopped && take.finalChunkSeen) settle();
      };
      take.onChunkAfterStop = check;
      take.onRecorderStopped = () => {
        stopped = true;
        check();
        if (!settled && grace === null) grace = setTimeout(settle, FINAL_CHUNK_GRACE_MS);
      };
      if (recorder.state === 'inactive') {
        // It stopped on its own and has already fired 'stop'; everything it
        // had was delivered before that event.
        stopped = true;
        take.finalChunkSeen = true;
        check();
        return;
      }
      try {
        recorder.stop();
      } catch {
        // InvalidStateError: it went inactive between the check and the
        // call. Same as having seen 'stop'; the grace timer bounds the wait.
        take.onRecorderStopped?.();
      }
    });
  }

  private afterRecording(take: Take): void {
    take.durationSec = this.measureDuration(take);
    if (take.oversize) {
      this.failOversize(take, 'client_cap');
      return;
    }
    if (take.bytes === 0) {
      // The encoder produced nothing (a dead camera). Not the candidate's
      // fault, so the attempt is offered again rather than spent.
      this.abandonTake(take);
      this.fail(recorderError('device_busy', 'empty_recording'));
      return;
    }
    take.recordingDone = true;
    if (take.driver) this.startFinish(take);
    const remaining = this.opts.question.attemptsAllowed - (take.attempt ?? take.expectedAttempt);
    if (this.opts.practice || remaining > 0) {
      const url = this.env.createObjectURL(new Blob(take.chunks, { type: take.mimeType }));
      take.playbackUrl = url;
      this.dispatch({ type: 'REVIEW', attempt: take.attempt, durationSec: take.durationSec, playbackUrl: url, mimeType: take.mimeType });
    } else {
      void this.completeTake(take);
    }
  }

  /**
   * WHY first-to-last chunk, not start() to stop: the permission prompt and
   * encoder warm-up delay the first frame by a device-dependent amount. The
   * first chunk carries about one timeslice of media, hence the + TIMESLICE.
   * Never more than maxSeconds: only a late timer could make it longer, and
   * the server's cross-check (maxSeconds + 5 s) must not reject a real answer.
   */
  private measureDuration(take: Take): number {
    if (take.firstChunkAt === null || take.lastChunkAt === null) return 0;
    const seconds = Math.min((take.lastChunkAt - take.firstChunkAt + TIMESLICE_MS) / 1000, this.opts.question.maxSeconds);
    return Math.round(seconds * 10) / 10;
  }

  // ── Upload and finalize ──

  /** viStartAnswer; never rejects. Sets take.start + driver, or take.beginError. */
  private beginTake(take: Take, retryOf: number | null): Promise<void> {
    const run = async () => {
      take.beginError = null;
      let response: ViStartAnswerResponse;
      try {
        response = await this.issueAttempt(take, retryOf);
      } catch (err) {
        // The server refused to reissue the pending attempt (409
        // retry_not_allowed: its data-bearing retries are spent, or it is no
        // longer the latest). Driven only by that 409, never by a local count
        // or a mime comparison (D-mime, D-retry-count, 2026-12-11): a pending
        // attempt is always offered first, whatever mime this browser now
        // records. At the START of a take the candidate asked for a new
        // recording, so a fresh attempt is what they asked for, if one is
        // left; attemptsLeft drops visibly.
        const canGoFresh =
          retryOf !== null &&
          !take.isUploadRetry &&
          !take.recordingDone &&
          isViApiError(err) &&
          err.code === 'retry_not_allowed' &&
          !take.noFreshFallback &&
          this.opts.question.attemptsAllowed - this.attemptsUsed > 0;
        if (!canGoFresh) {
          this.onBeginFailed(take, err);
          return;
        }
        take.retryOf = null;
        take.expectedAttempt = this.attemptsUsed + 1;
        this.attemptsUsed = take.expectedAttempt;
        this.emit();
        try {
          response = await this.issueAttempt(take, null);
        } catch (err2) {
          this.onBeginFailed(take, err2);
          return;
        }
      }
      if (this.disposed) return;
      if (take.discarded) {
        if (take.reuseIfIssued && (this.take === null || this.take === take)) {
          this.pendingAttempt = response.attempt;
          this.emit();
        }
        return;
      }
      take.start = response;
      take.attempt = response.attempt;
      if (take.issuedAt === null) take.issuedAt = this.env.now();
      this.attemptsUsed = Math.max(this.attemptsUsed, response.attempt);
      if (take.oversize) {
        // D-size: already over the cap; send nothing the server would delete.
        this.emit();
        return;
      }
      try {
        take.driver = createUploadDriver(response, take.mimeType, this.env.driverDeps);
      } catch (err) {
        this.onBeginFailed(take, err);
        return;
      }
      for (const chunk of take.chunks) this.feed(take, take.driver, chunk);
      if (take.recordingDone) this.startFinish(take);
      if (!this.dispatch({ type: 'ATTEMPT_ISSUED', attempt: response.attempt })) this.emit();
    };
    const promise = run();
    take.beginPromise = promise;
    return promise;
  }

  private onBeginFailed(take: Take, err: unknown): void {
    take.beginError = err;
    if (take.discarded || this.disposed) return;
    if (isTransientApiFailure(err)) return; // no answer yet; recording carries on and completeTake asks again
    const status = this.state.status;
    // A refusal (attempts exhausted, expired, cancelled...): stop now rather
    // than let the candidate talk into a recording that cannot be stored.
    // While 'uploading', completeTake() owns the failure instead.
    if (status === 'countdown' || status === 'recording' || status === 'stopping' || status === 'review') {
      // Audit #6: a 4xx refusal (invalid_request, unknown_question,
      // invalid_mime, expired...) issued no attempt, so give back the one
      // start() counted: recording again must not cost the candidate.
      // attempts_exhausted and retry_not_allowed are about the count itself.
      if (isViApiError(err) && err.code !== 'attempts_exhausted' && err.code !== 'retry_not_allowed') {
        if (take.retryOf !== null) this.pendingAttempt = take.retryOf;
        else this.attemptsUsed = Math.min(this.attemptsUsed, take.expectedAttempt - 1);
      }
      this.discardTake(take);
      this.take = null;
      this.failTake(err);
    }
  }

  /**
   * viStartAnswer with backoff. viStartAnswer is not idempotent: if a
   * request reached the server but its response was lost, asking again for a
   * fresh attempt would spend a second one (and with attemptsAllowed 1, lock
   * the candidate out). So after any failure that may have reached the
   * server, the next try first reads viSession (a GET that issues nothing):
   * if an attempt newer than ours was issued, that is ours, and it is
   * reissued with retryOfAttempt (A3) instead.
   */
  private issueAttempt(take: Take, retryOf: number | null): Promise<ViStartAnswerResponse> {
    const api = this.opts.api;
    if (!api) return Promise.reject(new UploadError('upload_failed', 0, 'no_api'));
    const { question } = this.opts;
    let retryOfAttempt = retryOf;
    // A previous viStartAnswer for this take may have landed unanswered.
    let reconcile = take.mayHaveOrphan;
    return withRetry(
      async () => {
        if (reconcile && retryOfAttempt === null) {
          const orphan = await this.findOrphanAttempt(api, take);
          reconcile = false;
          if (orphan !== null) retryOfAttempt = orphan;
        }
        const req: ViStartAnswerRequest = {
          questionId: question.id,
          mimeType: take.mimeType,
          audioOnly: take.profile === 'audio-only',
          lowBandwidth: take.lowBandwidth,
          multipart: !take.forceSinglePut && chooseMultipart(question.maxSeconds, this.env.effectiveType()),
        };
        if (retryOfAttempt !== null) req.retryOfAttempt = retryOfAttempt;
        try {
          const response = await api.startAnswer(req);
          take.mayHaveOrphan = false;
          return response;
        } catch (err) {
          if (isTransientApiFailure(err)) {
            reconcile = true;
            if (retryOfAttempt === null) take.mayHaveOrphan = true;
          }
          throw err;
        }
      },
      isTransientApiFailure,
      this.env.driverDeps
    );
  }

  private async findOrphanAttempt(api: RecorderApi, take: Take): Promise<number | null> {
    const session = await api.session();
    const entry = session.progress.find((p) => p.questionId === this.opts.question.id);
    if (!entry || entry.pendingAttempt === null) return null;
    return entry.attemptsUsed >= take.expectedAttempt && entry.pendingAttempt === entry.attemptsUsed ? entry.pendingAttempt : null;
  }

  private startFinish(take: Take): void {
    const driver = take.driver;
    if (!driver || take.finishPromise) return;
    take.finishPromise = driver.finish().then(
      (result) => {
        if (take.driver === driver) take.uploadResult = result;
      },
      (err: unknown) => {
        if (take.driver === driver && take.uploadFailure === null) take.uploadFailure = err;
      }
    );
  }

  private async ensureUploaded(take: Take): Promise<void> {
    if (take.uploadResult) return;
    if (take.beginPromise) await take.beginPromise;
    if (!take.start) {
      if (take.beginError !== null && !isTransientApiFailure(take.beginError)) throw take.beginError;
      // The first viStartAnswer never got through: ask again now.
      await this.beginTake(take, take.retryOf);
      if (!take.start) throw take.beginError ?? new UploadError('upload_failed', 0, 'no_attempt');
    }
    this.startFinish(take);
    if (take.finishPromise) await take.finishPromise;
    if (!take.uploadResult) throw take.uploadFailure ?? new UploadError('upload_failed', 0, 'no_result');
  }

  private async completeTake(take: Take): Promise<void> {
    this.dispatch({ type: 'UPLOAD', attempt: take.attempt, phase: 'upload' });
    // Wave 3: the recording is complete and committed, so nothing more is
    // captured for this take. Camera off now, not at FINALIZED: the runner
    // moves on to the next question while this upload finishes in the
    // background (05 §1.4), and the next question's recorder opens its own
    // stream. Every later path re-acquires if it needs media (retake() and
    // the D-size re-record go through acquireFrom; retryUpload() needs none).
    this.releaseMedia();
    let outcome: FinalizeOutcome;
    try {
      await this.ensureUploaded(take);
      if (this.isStale(take)) return;
      this.dispatch({ type: 'UPLOAD', attempt: take.attempt, phase: 'finalize' });
      await this.waitForServerTiming(take);
      if (this.isStale(take)) return;
      outcome = await this.finalizeWithTimingRetry(take);
    } catch (err) {
      if (this.isStale(take)) return;
      take.lastFailure = err;
      if (isViApiError(err) && err.code === 'tampered') {
        // D-size: a tampered that survives the silent timing retry (audit
        // #3) is, in practice, the size refusal: the server has deleted the
        // object, so re-uploading the same bytes would loop. Same recovery as
        // the client-side cap: re-record on low bandwidth, same attempt, once.
        this.failOversize(take, 'server_tampered');
        return;
      }
      if (isUploadError(err) && (err.code === 'cors_etag_missing' || err.code === 'parts_exhausted')) {
        // Recovery for both is the same held recording as ONE PUT under the
        // same attempt: no part list to run out of, and no ETag to read.
        take.forceSinglePut = true;
      }
      this.failTake(err, true);
      return;
    }
    if (this.isStale(take)) return;
    const attempt = take.attempt ?? take.expectedAttempt;
    const durationSec = take.durationSec;
    this.discardTake(take); // frees the held chunks and the blob: URL
    this.take = null;
    this.dispatch({ type: 'FINALIZED', attempt, durationSec });
    this.releaseMedia(); // completion: camera off (§4.6)
    this.opts.onSubmitted({ durationSec, attempt, allAnswered: outcome.allAnswered });
  }

  /**
   * Audit #3. The server refuses a finalize as `tampered` when less than
   * durationSec x 0.5 has passed since the attempt's startedAt (AC-7), and it
   * stamps startedAt when it issues the attempt. Recording never waits for
   * viStartAnswer (a candidate whose connection stalls in the think phase can
   * still answer), so when the issue reply was late (offline, or transient
   * failures across think and record time) startedAt can fall AFTER the
   * recording ended, and an honest finalize would be refused.
   *
   * So the finalize is held until issuedAt + durationSec x 0.5 + margin.
   * issuedAt is when the reply arrived on this device; the server stamped
   * startedAt before sending it, so waiting from issuedAt is always at least
   * as long as the server needs, and no clock comparison is involved. For an
   * attempt issued during the think phase the recording itself already
   * covers it and there is no wait. The candidate stays in 'uploading', never
   * sees an error.
   */
  private async waitForServerTiming(take: Take): Promise<void> {
    if (take.issuedAt === null) return;
    const readyAt = take.issuedAt + take.durationSec * 500 + TIMING_MARGIN_MS;
    const waitMs = Math.ceil(readyAt - this.env.now());
    if (waitMs > 0) await this.env.driverDeps.sleep(waitMs);
  }

  /** One silent retry after `tampered`, a full timing window later, in case the wait above was still short. */
  private async finalizeWithTimingRetry(take: Take): Promise<FinalizeOutcome> {
    try {
      return await this.finalize(take);
    } catch (err) {
      if (!(isViApiError(err) && err.code === 'tampered') || take.timingRetried) throw err;
      take.timingRetried = true;
      await this.env.driverDeps.sleep(take.durationSec * 500 + TIMING_MARGIN_MS);
      if (this.isStale(take)) throw err;
      return this.finalize(take);
    }
  }

  /**
   * viFinalizeAnswer with backoff. A 502 complete_failed retries the
   * finalize only, never the recording (03 §4 step 2).
   *
   * Audit #1: once any finalize for this take has been sent, every later one
   * (an automatic retry here, or a manual retryUpload()) checks viSession
   * first, because the earlier one may have landed with its reply lost. And
   * a 409 already_submitted in reply to the recorder's OWN finalize of the
   * current attempt means that earlier finalize submitted the interview: it
   * is success, not an error. (A repeat finalize of the last answer returns
   * already_submitted; of any other answer, 200.) This applies only here,
   * never to viStartAnswer.
   */
  private finalize(take: Take): Promise<FinalizeOutcome> {
    const api = this.opts.api;
    const start = take.start;
    const upload = take.uploadResult;
    if (!api || !start || !upload) return Promise.reject(new UploadError('upload_failed', 0, 'finalize_without_upload'));
    const questionId = this.opts.question.id;
    const req: ViFinalizeAnswerRequest = {
      questionId,
      attempt: start.attempt,
      durationSec: take.durationSec,
      sizeBytes: upload.sizeBytes,
      blurEvents: take.blurEvents,
      userAgent: this.env.userAgent,
    };
    if (upload.parts) {
      req.uploadId = start.uploadId;
      req.completeToken = start.completeToken;
      req.parts = upload.parts;
    }
    return withRetry(
      async (): Promise<FinalizeOutcome> => {
        if (take.finalizeSent) {
          const session = await api.session();
          const answered = session.progress.some((p) => p.questionId === questionId && p.answered);
          if (session.status === 'submitted' || answered) return { allAnswered: session.status === 'submitted' };
        }
        take.finalizeSent = true;
        try {
          const res = await api.finalizeAnswer(req);
          return { allAnswered: res.allAnswered };
        } catch (err) {
          if (isViApiError(err) && err.code === 'already_submitted') return { allAnswered: true };
          throw err;
        }
      },
      isTransientApiFailure,
      this.env.driverDeps
    );
  }

  /** Maps a take failure onto the taxonomy and enters 'error'. `keepTake` keeps the recording for retryUpload(). */
  private failTake(err: unknown, keepTake = false): void {
    // D-N1: a 401 after the link has worked here means it was rotated. The
    // recording cannot be uploaded with this token; the new link's session
    // offers the attempt again (pendingAttempt), so it is not kept.
    let error = toRecorderErrorForLink(err, this.sessionEstablished);
    if (error.code === 'attempts_exhausted') this.attemptsUsed = Math.max(this.attemptsUsed, this.opts.question.attemptsAllowed);
    if (error.recovery === 'retake' && this.opts.question.attemptsAllowed - this.attemptsUsed <= 0) {
      error = { ...error, recovery: 'contact-recruiter', action: 'Contact the recruiter who invited you.' };
    }
    const keep = keepTake && error.recovery === 'retry-upload';
    if (!keep && this.take) {
      this.discardTake(this.take);
      this.take = null;
    }
    this.fail(error, keep);
  }

  /** D-size cap for the current question: the number the server checks on finalize. */
  private uploadCap(): number {
    return maxUploadBytes(this.opts.question.maxSeconds);
  }

  /**
   * D-size: drop the oversize recording and offer ONE re-record on the
   * low-bandwidth profile as a retry of the same attempt (retryOfAttempt).
   * A second oversize on the same question offers nothing that could loop:
   * with an attempt still unissued the candidate records again on that fresh
   * attempt (AC-19: a question with attempts left cannot be skipped, so
   * "contact the recruiter" would be a dead end), low-bandwidth still on;
   * with none left the question is over and the runner offers Continue,
   * which marks it not answered. Bounded by attemptsAllowed either way.
   */
  private failOversize(take: Take, reason: string): void {
    this.abandonTake(take); // pendingAttempt = this attempt, for retryOfAttempt
    if (this.oversizeRerecordOffered) {
      if (!this.opts.practice && this.attemptsUsed < this.opts.question.attemptsAllowed) {
        // Not this attempt again (it already failed twice): the next retake asks for a fresh one.
        this.pendingAttempt = null;
        this.fail(
          recorderError('upload_failed', `${reason}_again`, {
            message: 'This answer is still too large to accept, even in low-bandwidth mode.',
            action: 'Record it again. This uses your next try.',
            recovery: 'retake',
          })
        );
        return;
      }
      this.fail(
        recorderError('upload_failed', `${reason}_again`, {
          message: 'This answer is still too large to accept, even in low-bandwidth mode.',
          action: 'Contact the recruiter who invited you.',
          recovery: 'contact-recruiter',
        })
      );
      return;
    }
    this.oversizeRerecordOffered = true;
    this.fail(
      recorderError('upload_failed', reason, {
        message: 'This answer came out larger than we can accept.',
        action: 'Record it again in low-bandwidth mode. This does not use up an attempt.',
        recovery: 'rerecord-low-bandwidth',
      })
    );
  }

  /** Wraps the endpoint calls so any success marks the link as working (D-N1). */
  private trackLink(api: RecorderApi): RecorderApi {
    const ok = <T>(value: T): T => {
      this.sessionEstablished = true;
      return value;
    };
    return {
      startAnswer: (req) => api.startAnswer(req).then(ok),
      finalizeAnswer: (req) => api.finalizeAnswer(req).then(ok),
      session: () => api.session().then(ok),
    };
  }

  private isStale(take: Take): boolean {
    return this.disposed || take !== this.take || take.discarded;
  }

  // ── Take lifecycle ──

  /** Drops a take: stops its recorder, aborts its upload, frees its memory. */
  private discardTake(take: Take): void {
    take.discarded = true;
    take.onChunkAfterStop = null;
    take.onRecorderStopped = null;
    if (take === this.take) {
      this.clearTimers();
      const recorder = this.recorder;
      this.recorder = null;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Already inactive: nothing left to stop.
        }
      }
    }
    void take.driver?.abort();
    if (take.playbackUrl) {
      this.env.revokeObjectURL(take.playbackUrl);
      take.playbackUrl = null;
    }
    take.chunks.length = 0;
  }

  /**
   * Discard a take that recorded nothing usable, and offer its attempt again
   * (retryOfAttempt, A3) instead of spending it. Since 2026-12-11 the server
   * does not count such a retry against uploadRetries (nothing reached R2).
   */
  private abandonTake(take: Take): void {
    if (!this.opts.practice) {
      if (take.attempt !== null) this.pendingAttempt = take.attempt;
      else if (take.retryOf !== null) this.pendingAttempt = take.retryOf;
      else take.reuseIfIssued = true;
    }
    this.discardTake(take);
    if (take === this.take) this.take = null;
  }

  // ── Media ──

  private mediaUsable(): boolean {
    return this.media !== null && !this.media.ended && this.media.profile === profileFor(this.opts);
  }

  private async acquireFrom(event: 'RETAKE' | 'RESET'): Promise<void> {
    this.dispatch({ type: event, mediaLive: false });
    await this.acquire();
  }

  private openMedia(stream: MediaStream, profile: CaptureProfile): LiveMedia {
    const media: LiveMedia = { stream, profile, audioContext: null, source: null, analyser: null, levels: null, ended: false };
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => this.onTrackEnded(media));
    }
    if (stream.getAudioTracks().length > 0) {
      const context = this.env.createAudioContext();
      if (context) {
        media.audioContext = context;
        try {
          const source = context.createMediaStreamSource(stream);
          const analyser = context.createAnalyser();
          analyser.fftSize = 256;
          // Analyser only, never connected to the destination: connecting it
          // would play the microphone back through the speakers.
          source.connect(analyser);
          media.source = source;
          media.analyser = analyser;
          media.levels = new Uint8Array(analyser.frequencyBinCount);
        } catch {
          // The meter is decorative and recording does not depend on it: the
          // level stays 0. The context is still closed in releaseMedia().
          media.analyser = null;
        }
      }
    }
    this.ensureFrameLoop();
    return media;
  }

  private onTrackEnded(media: LiveMedia): void {
    media.ended = true;
    if (media !== this.media || this.disposed) return;
    const status = this.state.status;
    if (status === 'recording') {
      void this.stopRecording();
    } else if (status === 'ready' || status === 'countdown') {
      if (this.take) this.abandonTake(this.take);
      this.fail(recorderError('device_busy', 'track_ended'));
    }
  }

  /**
   * Stops every track and closes the AudioContext. Called on error, on
   * completion, before re-acquiring, on pagehide and on dispose.
   * WHY every exit: a camera light left on is the most alarming thing a
   * candidate can see, and Chrome refuses new AudioContexts after a handful
   * of unclosed ones.
   */
  private releaseMedia(): void {
    const media = this.media;
    this.media = null;
    this.audioLevel = 0;
    if (!media) return;
    stopStream(media.stream);
    if (media.source) media.source.disconnect();
    const context = media.audioContext;
    if (context && context.state !== 'closed') {
      // close() rejects only if the context is already closing; it is gone either way.
      void context.close().catch(() => undefined);
    }
    if (this.previewEl && this.previewEl.srcObject === media.stream) this.previewEl.srcObject = null;
  }

  /**
   * BROWSER ASSUMPTION (iOS Safari): without playsInline, muted and
   * autoplay the preview goes fullscreen and the layout collapses, or never
   * plays at all. Set as properties AND attributes: React writes `muted` as
   * a property only, and older WebKit reads the attribute.
   */
  private attachPreviewStream(): void {
    const el = this.previewEl;
    if (!el) return;
    el.muted = true;
    el.defaultMuted = true;
    el.playsInline = true;
    el.autoplay = true;
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.setAttribute('muted', '');
    el.setAttribute('autoplay', '');
    const media = this.media;
    if (!media) {
      if (el.srcObject) el.srcObject = null;
      return;
    }
    if (el.srcObject !== media.stream) el.srcObject = media.stream;
    const playing = el.play() as Promise<void> | undefined;
    if (!playing) return;
    playing.then(
      () => this.setPreviewNeedsTap(false),
      (err: unknown) => {
        // AbortError: superseded by a newer srcObject, harmless. Anything
        // else (NotAllowedError in Low Power Mode) needs a tap: surfaced.
        if (errorName(err) !== 'AbortError') this.setPreviewNeedsTap(true);
      }
    );
  }

  private setPreviewNeedsTap(value: boolean): void {
    if (this.previewNeedsTap === value || this.disposed) return;
    this.previewNeedsTap = value;
    this.emit();
  }

  // ── Listeners ──

  private installListeners(): void {
    const win = this.env.windowTarget;
    const doc = this.env.documentTarget;
    if (win) {
      win.addEventListener('blur', this.onBlur);
      win.addEventListener('focus', this.onFocus);
      win.addEventListener('pagehide', this.onPageHide);
      win.addEventListener('pageshow', this.onPageShow);
      this.unsubscribers.push(() => {
        win.removeEventListener('blur', this.onBlur);
        win.removeEventListener('focus', this.onFocus);
        win.removeEventListener('pagehide', this.onPageHide);
        win.removeEventListener('pageshow', this.onPageShow);
      });
    }
    if (doc) {
      doc.addEventListener('visibilitychange', this.onVisibility);
      this.unsubscribers.push(() => doc.removeEventListener('visibilitychange', this.onVisibility));
    }
    this.unsubscribers.push(
      this.env.driverDeps.network.subscribe((online) => {
        this.offline = !online;
        this.emit();
      })
    );
  }

  /**
   * Blur and visibilitychange both fire on a tab switch; counting each would
   * double it. One "away" period counts once, and only while recording (§4.4).
   */
  private readonly onBlur = (): void => this.markAway();
  private readonly onFocus = (): void => this.markBack();
  private readonly onVisibility = (): void => {
    if (this.env.documentTarget?.visibilityState === 'hidden') this.markAway();
    else this.markBack();
  };

  private markAway(): void {
    if (this.away) return;
    this.away = true;
    if (this.state.status === 'recording' && this.take) {
      this.take.blurEvents += 1;
      this.emit();
    }
  }

  private markBack(): void {
    this.away = false;
  }

  /**
   * Navigation away, including into the back-forward cache: camera off now,
   * whatever React does or does not get to run. A recording in progress is
   * stopped and kept; a waiting state drops to idle so it never claims a
   * stream it no longer has.
   */
  private readonly onPageHide = (): void => {
    const status = this.state.status;
    if (status === 'recording') void this.stopRecording();
    if (status === 'countdown' && this.take) this.abandonTake(this.take);
    this.releaseMedia();
    if (status === 'ready' || status === 'countdown' || status === 'requesting-permission') {
      this.acquireSeq += 1;
      this.clearTimers();
      this.dispatch({ type: 'RESET', mediaLive: false });
    }
  };

  /** Back from the back-forward cache: reopen the devices that pagehide closed. */
  private readonly onPageShow = (event: Event): void => {
    if ((event as PageTransitionEvent).persisted && this.state.status === 'idle') void this.acquire();
  };

  private readonly onBeforeUnload = (event: Event): string => {
    // BROWSER ASSUMPTION: modern browsers show their own text; preventDefault
    // plus a returnValue string is what makes them show the dialog at all.
    event.preventDefault();
    (event as BeforeUnloadEvent).returnValue = LEAVE_WARNING;
    return LEAVE_WARNING;
  };

  private setUnloadGuard(armed: boolean): void {
    const win = this.env.windowTarget;
    if (!win || armed === this.unloadArmed) return;
    this.unloadArmed = armed;
    // Added only while armed: a standing beforeunload listener keeps the
    // page out of the back-forward cache in some browsers.
    if (armed) win.addEventListener('beforeunload', this.onBeforeUnload);
    else win.removeEventListener('beforeunload', this.onBeforeUnload);
  }

  // ── State plumbing ──

  private fail(failure: RecorderError, keepTake = false): void {
    let error = failure;
    // Audit #6: 'retry-upload' re-sends the recording this tab holds. Once
    // the recording is gone it would do nothing, a dead end, so offer what
    // does work: record again (the attempt was given back if none was
    // issued), or the recruiter when no recordings are left.
    if (error.recovery === 'retry-upload' && !(keepTake && this.take)) {
      error =
        this.attemptsLeft() > 0
          ? { ...error, recovery: 'retake', action: 'Record your answer again.' }
          : { ...error, recovery: 'contact-recruiter', action: 'Contact the recruiter who invited you.' };
    }
    if (!keepTake && this.take) {
      this.discardTake(this.take);
      this.take = null;
    }
    this.clearTimers();
    if (this.recorder) {
      const recorder = this.recorder;
      this.recorder = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Already inactive.
        }
      }
    }
    this.releaseMedia(); // error: camera off (§4.6)
    this.dispatch({ type: 'FAIL', error });
  }

  private clearTimers(): void {
    if (this.thinkTimer !== null) {
      clearTimeout(this.thinkTimer);
      this.thinkTimer = null;
    }
    if (this.capTimer !== null) {
      clearTimeout(this.capTimer);
      this.capTimer = null;
    }
  }

  private dispatch(event: RecorderEvent): boolean {
    if (this.disposed) return false;
    const next = transition(this.state, event);
    if (!next) return false;
    this.state = next;
    if (next.status === 'countdown' || next.status === 'recording') {
      this.secondsLeft = Math.max(0, Math.ceil((next.endsAt - this.env.now()) / 1000));
    } else if (next.status === 'ready' || next.status === 'idle') {
      this.secondsLeft = this.opts.question.maxSeconds;
    }
    this.setUnloadGuard(guardsUnload(next, this.opts.practice));
    this.ensureFrameLoop();
    this.emit();
    return true;
  }

  attemptsLeft(): number {
    const allowed = this.opts.question.attemptsAllowed;
    if (this.opts.practice) return allowed;
    return Math.max(0, allowed - this.attemptsUsed + (this.pendingAttempt !== null ? 1 : 0));
  }

  private currentUploadProgress(): number {
    if (this.state.status === 'submitted') return this.opts.practice ? 0 : 1;
    const take = this.take;
    if (!take) return 0;
    if (take.uploadResult) return 1;
    return take.driver ? Math.round(take.driver.progress * 100) / 100 : 0;
  }

  /**
   * One rAF loop paints the countdown, the upload bar and the level meter.
   * Display only: the cap is the setTimeout in beginRecording().
   */
  private ensureFrameLoop(): void {
    if (this.disposed || this.frame !== null) return;
    const needed = this.media !== null || ACTIVE_STATUSES.includes(this.state.status);
    if (needed) this.frame = this.env.requestFrame(this.onFrame);
  }

  private readonly onFrame = (): void => {
    this.frame = null;
    if (this.disposed) return;
    let changed = false;
    const s = this.state;
    const now = this.env.now();
    if (s.status === 'countdown' || s.status === 'recording') {
      const left = Math.max(0, Math.ceil((s.endsAt - now) / 1000));
      if (left !== this.secondsLeft) {
        this.secondsLeft = left;
        changed = true;
      }
    }
    const progress = this.currentUploadProgress();
    if (progress !== this.uploadProgress) {
      this.uploadProgress = progress;
      changed = true;
    }
    const media = this.media;
    if (media?.analyser && media.levels && now - this.lastLevelAt >= LEVEL_INTERVAL_MS) {
      this.lastLevelAt = now;
      media.analyser.getByteFrequencyData(media.levels);
      let sum = 0;
      for (const v of media.levels) sum += v;
      const average = media.levels.length ? sum / media.levels.length / 255 : 0;
      // Speech fills only part of the spectrum, so the raw average sits low;
      // the gain makes ordinary speaking fill most of the 12-bar meter.
      const level = Math.round(Math.min(1, average * 3) * 50) / 50;
      if (level !== this.audioLevel) {
        this.audioLevel = level;
        changed = true;
      }
    }
    if (changed) this.emit();
    this.ensureFrameLoop();
  };

  private buildSnapshot(): RecorderSnapshot {
    return {
      state: this.state,
      secondsLeft: this.secondsLeft,
      uploadProgress: this.state.status === 'submitted' ? this.currentUploadProgress() : this.uploadProgress,
      audioLevel: this.audioLevel,
      attemptsLeft: this.attemptsLeft(),
      offline: this.offline,
      blurEvents: this.take?.blurEvents ?? 0,
      previewNeedsTap: this.previewNeedsTap,
      mimeType: this.take?.mimeType ?? null,
      lowBandwidth: this.opts.lowBandwidth,
    };
  }

  private emit(): void {
    if (this.disposed) return;
    this.snapshot = this.buildSnapshot();
    for (const listener of [...this.listeners]) listener();
  }
}
