// Video interviews (Wave 2): MediaRecorder codec negotiation, 04-recorder-spec.md §1.
//
// BROWSER ASSUMPTION (Safari): Safari, desktop and iOS, records MP4
// (H.264/AAC) and has historically REJECTED every video/webm type. Chrome,
// Edge and Firefox record WebM. So no mime type is ever hardcoded anywhere in
// the recorder: we walk an ordered candidate list and take the first one
// MediaRecorder.isTypeSupported() accepts. Every candidate is on the server's
// allowlist (03-api-contract.md §3 step 4), and the exact string chosen here
// is what viStartAnswer receives and what the single-PUT Content-Type is.
//
// Framework-free; no React import.

export const VIDEO_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
] as const;

export const AUDIO_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'] as const;

export type RecordingExtension = 'webm' | 'mp4' | 'm4a';

export interface NegotiatedCodec {
  mimeType: string;
  ext: RecordingExtension;
}

/**
 * The browser surface codec negotiation needs. Injected so the unit tests can
 * describe a Chrome-like, Safari-like or in-app-browser-like environment
 * without a real MediaRecorder.
 */
export interface CodecEnv {
  MediaRecorder?: { isTypeSupported?: (type: string) => boolean };
  /** navigator.mediaDevices.getUserMedia, or undefined. */
  getUserMedia?: unknown;
}

export function browserCodecEnv(): CodecEnv {
  return {
    MediaRecorder: typeof MediaRecorder === 'undefined' ? undefined : MediaRecorder,
    // BROWSER ASSUMPTION: navigator.mediaDevices is undefined outside a secure
    // context (plain http other than localhost) and in some in-app browsers
    // (older Instagram, some Android WebViews), so this one check catches both.
    getUserMedia:
      typeof navigator === 'undefined' || !navigator.mediaDevices
        ? undefined
        : navigator.mediaDevices.getUserMedia,
  };
}

/**
 * Guards the whole module: both MediaRecorder and getUserMedia must exist.
 * Checked before the candidate starts, so an in-app browser is told to open
 * the link in a real browser up front rather than failing at question 3.
 */
export function isRecordingSupported(env: CodecEnv = browserCodecEnv()): boolean {
  return (
    env.MediaRecorder !== undefined &&
    typeof env.MediaRecorder.isTypeSupported === 'function' &&
    typeof env.getUserMedia === 'function'
  );
}

/** video/webm* -> webm, video/mp4* -> mp4, audio/webm* -> webm, audio/mp4* -> m4a. Null for anything else. */
export function extensionForMime(mimeType: string): RecordingExtension | null {
  const base = mimeType.split(';')[0].trim().toLowerCase();
  switch (base) {
    case 'video/webm':
    case 'audio/webm':
      return 'webm';
    case 'video/mp4':
      return 'mp4';
    case 'audio/mp4':
      return 'm4a';
    default:
      return null;
  }
}

function supports(env: CodecEnv, type: string): boolean {
  const isTypeSupported = env.MediaRecorder?.isTypeSupported;
  if (typeof isTypeSupported !== 'function') return false;
  try {
    // Called on the constructor, as the platform requires.
    return isTypeSupported.call(env.MediaRecorder, type) === true;
  } catch {
    // Some WebViews throw instead of returning false for an unknown type;
    // that is the same answer ("not this one"), so try the next candidate.
    return false;
  }
}

/**
 * The first candidate this browser can record, or null when it can record
 * nothing (the UI shows the unsupported-browser screen, with "try audio only"
 * when negotiate(true) still succeeds).
 */
export function negotiate(audioOnly: boolean, env: CodecEnv = browserCodecEnv()): NegotiatedCodec | null {
  if (!isRecordingSupported(env)) return null;
  const candidates: readonly string[] = audioOnly ? AUDIO_CANDIDATES : VIDEO_CANDIDATES;
  for (const mimeType of candidates) {
    if (!supports(env, mimeType)) continue;
    const ext = extensionForMime(mimeType);
    if (ext) return { mimeType, ext };
  }
  return null;
}
