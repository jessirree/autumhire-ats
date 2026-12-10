// Video interviews (Wave 2): capture constraints, bitrates, the connection
// estimate and the getUserMedia error map, 04-recorder-spec.md §2.
//
// Framework-free; no React import.
import { recorderError, type RecorderError } from './errors';

export type CaptureProfile = 'standard' | 'low-bandwidth' | 'audio-only';

const AUDIO_PROCESSING: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

// `ideal` everywhere except the frame-rate `max`, so a camera that cannot
// meet a value degrades instead of failing. `max` can still throw
// OverconstrainedError on odd hardware; acquireStream() steps down for that.
export const STANDARD: MediaStreamConstraints = {
  video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 }, facingMode: 'user' },
  audio: AUDIO_PROCESSING,
};

export const LOW_BANDWIDTH: MediaStreamConstraints = {
  video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 20, max: 24 }, facingMode: 'user' },
  audio: AUDIO_PROCESSING,
};

export const AUDIO_ONLY: MediaStreamConstraints = {
  video: false,
  audio: AUDIO_PROCESSING,
};

/** The last rung: let the browser pick anything that works. */
export const BARE_AV: MediaStreamConstraints = { video: true, audio: true };
export const BARE_AUDIO: MediaStreamConstraints = { video: false, audio: true };

/** Bits per second handed to MediaRecorder (§2 table). */
export const BITRATES: Record<CaptureProfile, { videoBitsPerSecond?: number; audioBitsPerSecond: number }> = {
  standard: { videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 96_000 },
  'low-bandwidth': { videoBitsPerSecond: 600_000, audioBitsPerSecond: 64_000 },
  'audio-only': { audioBitsPerSecond: 64_000 },
};

export function profileFor(mode: { audioOnly: boolean; lowBandwidth: boolean }): CaptureProfile {
  if (mode.audioOnly) return 'audio-only';
  return mode.lowBandwidth ? 'low-bandwidth' : 'standard';
}

export function constraintsFor(profile: CaptureProfile): MediaStreamConstraints {
  switch (profile) {
    case 'standard':
      return STANDARD;
    case 'low-bandwidth':
      return LOW_BANDWIDTH;
    case 'audio-only':
      return AUDIO_ONLY;
  }
}

/** The MediaRecorder options for a negotiated mime type and profile. */
export function recorderOptions(mimeType: string, profile: CaptureProfile): MediaRecorderOptions {
  return { mimeType, ...BITRATES[profile] };
}

// ── getUserMedia ─────────────────────────────────────────────────────

export type GetUserMedia = (constraints: MediaStreamConstraints) => Promise<MediaStream>;

function errorName(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'name' in err && typeof (err as { name: unknown }).name === 'string') {
    return (err as { name: string }).name;
  }
  return 'unknown';
}

function isOverconstrained(err: unknown): boolean {
  const name = errorName(err);
  // 'ConstraintNotSatisfiedError' is the pre-standard Chrome name.
  return name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError';
}

/**
 * The specific error map (§2). Mapped on `name`, not `instanceof`: Firefox
 * and older Chrome throw objects that are not DOMException instances, and
 * the legacy names below still appear on old Android builds.
 */
export function mapGetUserMediaError(err: unknown, audioOnly: boolean, canUseAudioOnly = false): RecorderError {
  const name = errorName(err);
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      // The candidate (or the OS) blocked access: browser-level instructions per platform.
      return recorderError('permission_denied', name);
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return audioOnly
        ? recorderError('no_camera', name, {
            message: 'We could not find a microphone on this device.',
            action: 'Connect a microphone or headset, then try again.',
            recovery: 'retry-devices',
          })
        : canUseAudioOnly
          ? recorderError('no_camera', name, { canUseAudioOnly: true })
          : // Audit #6: audio-only is not offered when the kit does not allow it (or cannot record).
            recorderError('no_camera', name, {
              canUseAudioOnly: false,
              action: 'Connect a camera, or try another device, then try again.',
              recovery: 'retry-devices',
            });
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      // Another app holds the device (Zoom, Teams), or the OS refused to
      // start it. Firefox reports a busy camera as AbortError.
      return recorderError('device_busy', name);
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      // Only reached once every rung of acquireStream() failed.
      return recorderError('device_busy', name);
    case 'SecurityError':
    case 'TypeError':
      // Insecure context, a permissions policy (an iframe or in-app browser)
      // or no media support at all: the candidate cannot fix it in place.
      return recorderError('unsupported_browser', name, { canUseAudioOnly: false });
    default:
      return recorderError('device_busy', 'unknown_getusermedia_error');
  }
}

/**
 * Requests the stream for a profile. OverconstrainedError steps down:
 * standard -> low bandwidth -> bare `{ video: true, audio: true }` (audio
 * only: processed -> bare audio). Any other error is thrown as-is for
 * mapGetUserMediaError to classify.
 */
export async function acquireStream(profile: CaptureProfile, getUserMedia: GetUserMedia): Promise<MediaStream> {
  const ladder: MediaStreamConstraints[] =
    profile === 'audio-only'
      ? [AUDIO_ONLY, BARE_AUDIO]
      : profile === 'low-bandwidth'
        ? [LOW_BANDWIDTH, BARE_AV]
        : [STANDARD, LOW_BANDWIDTH, BARE_AV];
  let lastError: unknown = null;
  for (const constraints of ladder) {
    try {
      return await getUserMedia(constraints);
    } catch (err) {
      if (!isOverconstrained(err)) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

// ── Connection estimate ──────────────────────────────────────────────

/** The Network Information API is not in lib.dom (Chromium only; absent on Safari and Firefox). */
export interface NetworkInformationLike {
  downlink?: number;
  effectiveType?: string;
}

export function readNetworkInformation(nav: unknown = typeof navigator === 'undefined' ? undefined : navigator): NetworkInformationLike | null {
  if (typeof nav !== 'object' || nav === null || !('connection' in nav)) return null;
  const connection = (nav as { connection?: unknown }).connection;
  if (typeof connection !== 'object' || connection === null) return null;
  const c = connection as { downlink?: unknown; effectiveType?: unknown };
  return {
    downlink: typeof c.downlink === 'number' ? c.downlink : undefined,
    effectiveType: typeof c.effectiveType === 'string' ? c.effectiveType : undefined,
  };
}

export const LOW_BANDWIDTH_THRESHOLD_MBPS = 1.5;

export interface ConnectionEstimate {
  downlinkMbps: number | null;
  effectiveType: string | null;
  /** Suggested default for the low-bandwidth toggle; the candidate can override it. */
  lowBandwidth: boolean;
  source: 'network-information' | 'probe' | 'none';
}

export interface EstimateOptions {
  /** A same-origin asset to time. Defaults to the app's favicon (about 40 KB). */
  probeUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  nav?: unknown;
  /** Give up after this long; a probe that slow means a slow link. */
  timeoutMs?: number;
}

/**
 * Under 1.5 Mbps, default to low bandwidth. Uses navigator.connection when
 * present (Chromium); otherwise times a fetch of a known asset (Safari has no
 * Network Information API); defaults to standard when neither is available.
 *
 * The probe measures body time after the headers arrive, so round-trip
 * latency on a distant link is not mistaken for low bandwidth. It is still a
 * rough figure from a small asset: it decides a default, not a hard limit.
 */
export async function estimateConnection(options: EstimateOptions = {}): Promise<ConnectionEstimate> {
  const info = readNetworkInformation(options.nav);
  if (info && typeof info.downlink === 'number' && info.downlink > 0) {
    return {
      downlinkMbps: info.downlink,
      effectiveType: info.effectiveType ?? null,
      lowBandwidth: info.downlink < LOW_BANDWIDTH_THRESHOLD_MBPS || isVerySlow(info.effectiveType ?? null),
      source: 'network-information',
    };
  }
  const fetchImpl = options.fetchImpl ?? (typeof fetch === 'undefined' ? undefined : fetch);
  if (!fetchImpl) return { downlinkMbps: null, effectiveType: null, lowBandwidth: false, source: 'none' };
  const now = options.now ?? (() => performance.now());
  const timeoutMs = options.timeoutMs ?? 5000;
  const url = `${options.probeUrl ?? '/favicon.jpg'}?vi-probe=${Date.now()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const t0 = now();
    const res = await fetchImpl(url, { cache: 'no-store', signal: controller.signal });
    if (!res.ok) return { downlinkMbps: null, effectiveType: null, lowBandwidth: false, source: 'none' };
    const t1 = now();
    const bytes = (await res.arrayBuffer()).byteLength;
    const t2 = now();
    const bodySeconds = Math.max((t2 - t1) / 1000, 0.001);
    // A tiny or cached body measures nothing useful; fall back to the whole request time.
    const seconds = bytes < 16 * 1024 ? Math.max((t2 - t0) / 1000, 0.001) : bodySeconds;
    const mbps = (bytes * 8) / seconds / 1e6;
    return { downlinkMbps: mbps, effectiveType: null, lowBandwidth: mbps < LOW_BANDWIDTH_THRESHOLD_MBPS, source: 'probe' };
  } catch {
    // Not surfaced on purpose: this is a measurement, not a persistence path.
    // A probe that times out after 5 s on a ~40 KB asset means a link far
    // below 1.5 Mbps, so that outcome IS the measurement.
    if (controller.signal.aborted) {
      return { downlinkMbps: null, effectiveType: null, lowBandwidth: true, source: 'probe' };
    }
    // Offline or blocked: no estimate. The default is standard (§2), and the
    // upload path has its own offline handling.
    return { downlinkMbps: null, effectiveType: null, lowBandwidth: false, source: 'none' };
  } finally {
    clearTimeout(timer);
  }
}

export function isVerySlow(effectiveType: string | null | undefined): boolean {
  return effectiveType === 'slow-2g' || effectiveType === '2g';
}
