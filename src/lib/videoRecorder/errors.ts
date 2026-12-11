// Video interviews (Wave 2): the recorder's error taxonomy, 04-recorder-spec.md §6.
//
// Every error a candidate can see is one of nine codes, each with a cause and a
// next action in plain language. Raw exception text never reaches the
// candidate: `reason` carries a short machine token (an error name, an HTTP
// status, a driver code) for support, and is never a free-form message.
//
// Framework-free. No React, no Firebase. Only `import type` from the service
// module, so the unit tests load this file without initialising Firebase.
import type { ViApiError, ViErrorCode } from '../../services/videoInterviewService';

export type RecorderErrorCode =
  | 'unsupported_browser'
  | 'permission_denied'
  | 'no_camera'
  | 'device_busy'
  | 'attempts_exhausted'
  | 'upload_failed'
  | 'cors_etag_missing'
  | 'expired'
  | 'network_lost'
  /**
   * Decision D-N1 (2026-12-11): a token endpoint answered 401 after this tab
   * had a working session, so the link was rotated (a resend or a reminder).
   * Recorder-only: the server still answers a flat 401 'unauthorized', and
   * ViErrorCode is unchanged.
   */
  | 'link_replaced';

/** What the UI should offer. One primary next step per error. */
export type RecorderRecovery =
  | 'switch-browser' // unsupported_browser
  | 'unblock-permission' // permission_denied: show the platform's unblock steps, then retryDevices()
  | 'audio-only' // no_camera: setMode audioOnly
  | 'retry-devices' // device_busy: close other apps, retryDevices()
  | 'next-question' // attempts_exhausted
  | 'retry-upload' // upload_failed, network_lost, cors_etag_missing: retryUpload(), never a new attempt
  | 'retake' // record again: the server refused to reissue (409 retry_not_allowed), or nothing was issued
  | 'contact-recruiter' // expired, cancelled, link no longer valid
  | 'use-new-link' // link_replaced: open the newest emailed link; nothing in this tab can recover
  | 'rerecord-low-bandwidth'; // D-size: too large; retake() re-records on low bandwidth as the SAME attempt

export interface RecorderError {
  code: RecorderErrorCode;
  /** Candidate-facing cause, plain language. */
  message: string;
  /** Candidate-facing next step. */
  action: string;
  recovery: RecorderRecovery;
  /** Machine token for support (e.g. 'NotReadableError', 'parts_exhausted', 'http_403'). Never shown raw. */
  reason: string;
  /** True when audio-only negotiation succeeded, so the UI can offer "try audio only". */
  canUseAudioOnly: boolean;
}

const COPY: Record<RecorderErrorCode, { message: string; action: string; recovery: RecorderRecovery }> = {
  unsupported_browser: {
    message: 'This browser cannot record video interviews.',
    action: 'Open your link in Chrome, Safari (14.3 or newer), Firefox or Edge.',
    recovery: 'switch-browser',
  },
  permission_denied: {
    message: 'Your camera or microphone is blocked for this site.',
    action: 'Allow camera and microphone access in your browser settings, then try again.',
    recovery: 'unblock-permission',
  },
  no_camera: {
    message: 'We could not find a camera on this device.',
    action: 'You can record your answers with audio only instead.',
    recovery: 'audio-only',
  },
  device_busy: {
    message: 'Your camera or microphone is being used by another app.',
    action: 'Close apps such as Zoom, Teams or WhatsApp, then try again.',
    recovery: 'retry-devices',
  },
  attempts_exhausted: {
    message: 'You have used all the recordings allowed for this question.',
    action: 'Continue to the next question.',
    recovery: 'next-question',
  },
  upload_failed: {
    message: 'Your answer could not be uploaded.',
    action: 'Try the upload again. This does not use up one of your attempts.',
    recovery: 'retry-upload',
  },
  cors_etag_missing: {
    message: 'There is a configuration problem on our side.',
    action: 'Try the upload again. If it keeps failing, contact the recruiter.',
    recovery: 'retry-upload',
  },
  expired: {
    message: 'This interview is no longer open.',
    action: 'Contact the recruiter who invited you.',
    recovery: 'contact-recruiter',
  },
  link_replaced: {
    // Exact copy, decided 2026-12-11. Do not reword.
    message: 'This link was replaced. Check your email for the new one',
    action: 'Open the newest link we emailed you. Your progress is kept.',
    recovery: 'use-new-link',
  },
  network_lost: {
    message: 'Your connection dropped.',
    action: 'We will keep trying. When you are back online, try the upload again. Your answer is safe on this device.',
    recovery: 'retry-upload',
  },
};

export function recorderError(
  code: RecorderErrorCode,
  reason: string,
  extras: Partial<Pick<RecorderError, 'message' | 'action' | 'recovery' | 'canUseAudioOnly'>> = {}
): RecorderError {
  const base = COPY[code];
  return {
    code,
    message: extras.message ?? base.message,
    action: extras.action ?? base.action,
    recovery: extras.recovery ?? base.recovery,
    reason,
    canUseAudioOnly: extras.canUseAudioOnly ?? false,
  };
}

export function isRecorderError(value: unknown): value is RecorderError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    'recovery' in value &&
    'reason' in value &&
    typeof (value as { code: unknown }).code === 'string' &&
    (value as { code: string }).code in COPY
  );
}

/**
 * Duck-typed, so this module never imports the service at runtime (which
 * would initialise Firebase in the unit tests). Matches the class in
 * videoInterviewService.ts: name 'ViApiError', numeric status, string code.
 */
export function isViApiError(value: unknown): value is ViApiError {
  return (
    value instanceof Error &&
    value.name === 'ViApiError' &&
    typeof (value as { status?: unknown }).status === 'number' &&
    typeof (value as { code?: unknown }).code === 'string'
  );
}

/** Upload-driver failures. `network_lost` = the last try never reached a server. */
export type UploadErrorCode = 'cors_etag_missing' | 'parts_exhausted' | 'upload_failed' | 'network_lost' | 'aborted';

export class UploadError extends Error {
  readonly code: UploadErrorCode;
  /** HTTP status of the last response, 0 when none arrived. */
  readonly status: number;
  constructor(code: UploadErrorCode, status = 0, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'UploadError';
    this.code = code;
    this.status = status;
  }
}

export function isUploadError(value: unknown): value is UploadError {
  return value instanceof Error && value.name === 'UploadError' && typeof (value as { code?: unknown }).code === 'string';
}

/** A token-endpoint refusal mapped onto the taxonomy. */
export function fromViApiError(err: ViApiError): RecorderError {
  const code: ViErrorCode = err.code;
  const reason = `${code}_${err.status}`;
  switch (code) {
    case 'expired':
      return recorderError('expired', reason, { message: 'The deadline for this interview has passed.' });
    case 'cancelled':
      return recorderError('expired', reason, { message: 'This interview has been cancelled.' });
    case 'unauthorized':
      return recorderError('expired', reason, {
        message: 'This interview link is no longer valid. A newer link may have been sent to you.',
        action: 'Check your email for the latest link, or contact the recruiter.',
      });
    case 'already_submitted':
      return recorderError('expired', reason, {
        message: 'This interview has already been submitted.',
        action: 'There is nothing more to do. The recruiter will be in touch.',
      });
    case 'attempts_exhausted':
      return recorderError('attempts_exhausted', reason);
    case 'invalid_mime':
      // The browser negotiated a type the server will not store: a browser
      // problem from the candidate's point of view.
      return recorderError('unsupported_browser', reason);
    case 'retry_not_allowed':
      // The server's call, never a local count: its data-bearing retries
      // (uploadRetries) are spent, or the attempt is no longer the latest.
      // The controller decides between 'retake' and 'contact-recruiter'.
      return recorderError('upload_failed', reason, {
        message: 'This answer could not be uploaded after several tries.',
        action: 'Record this answer again.',
        recovery: 'retake',
      });
    case 'attempts_remaining':
      // viSkipQuestion only; the recorder never calls it. Listed so the switch stays total.
      return recorderError('upload_failed', reason);
    case 'upload_missing':
    case 'complete_failed':
    case 'tampered':
    case 'invalid_request':
    case 'unknown_question':
    case 'rate_limited':
      return recorderError('upload_failed', reason);
    case 'server_error':
      // status 0 = the request never reached the service (videoInterviewService.ts tokenRequest).
      return err.status === 0 ? recorderError('network_lost', reason) : recorderError('upload_failed', reason);
  }
}

export function fromUploadError(err: UploadError): RecorderError {
  switch (err.code) {
    case 'cors_etag_missing':
      return recorderError('cors_etag_missing', 'cors_etag_missing');
    case 'parts_exhausted':
      // Retried as a single PUT of the recording already held (A3, same
      // attempt), so the candidate does not have to re-record.
      return recorderError('upload_failed', 'parts_exhausted');
    case 'network_lost':
      return recorderError('network_lost', 'network_lost');
    case 'upload_failed':
      return recorderError('upload_failed', err.status ? `http_${err.status}` : 'upload_failed');
    case 'aborted':
      return recorderError('upload_failed', 'aborted');
  }
}

/** Last resort: anything unexpected becomes a typed error with a generic reason, never its message. */
/**
 * D-N1: a 401 'unauthorized' from viStartAnswer, viFinalizeAnswer or
 * viSession, once this tab has had a working session, means the token was
 * rotated. Before any session was established, a 401 keeps its old meaning
 * (fromViApiError: the link is not valid). Exported so the screens map their
 * own viSession calls the same way.
 */
export function isLinkReplaced(err: unknown, sessionEstablished: boolean): boolean {
  return sessionEstablished && isViApiError(err) && err.code === 'unauthorized';
}

export function linkReplacedError(): RecorderError {
  return recorderError('link_replaced', 'unauthorized_after_session');
}

/** toRecorderError, aware of whether the link has already worked in this tab. */
export function toRecorderErrorForLink(err: unknown, sessionEstablished: boolean): RecorderError {
  return isLinkReplaced(err, sessionEstablished) ? linkReplacedError() : toRecorderError(err);
}

export function toRecorderError(err: unknown): RecorderError {
  if (isRecorderError(err)) return err;
  if (isUploadError(err)) return fromUploadError(err);
  if (isViApiError(err)) return fromViApiError(err);
  // fetch's own TypeErrors are already wrapped (UploadError / ViApiError
  // status 0), so a bare one here is a bug, not a dropped connection.
  const name = err instanceof Error ? err.name : typeof err;
  return recorderError('upload_failed', `unexpected_${name}`);
}
