// Video interviews: the three token endpoints (viSession, viStartAnswer,
// viFinalizeAnswer) and their error class, with NO Firebase import.
//
// Why a separate module (Wave 3, 2026-12-11): the public recording flow at
// /vi/:token authorises on the token alone and must not pull Firebase Auth in
// at render. videoInterviewService.ts imports lib/firebase (which calls
// getAuth), so anything importing these calls from there loads Auth too. The
// recorder (useRecorder) and the candidate pages import the calls from here;
// videoInterviewService.ts re-exports them, so staff code and the contract's
// "import from videoInterviewService.ts" still hold. Types are imported from
// the service with `import type` (erased at build time, so no runtime import).
//
// The token goes in the Authorization header, never the query string
// (03 "Auth model"), and every request is sent with no Referer: the page URL
// carries the raw token in its path.
import type {
  ViErrorCode,
  ViFinalizeAnswerRequest,
  ViFinalizeAnswerResponse,
  ViSessionResponse,
  ViSkipQuestionRequest,
  ViSkipQuestionResponse,
  ViStartAnswerRequest,
  ViStartAnswerResponse,
} from './videoInterviewService';
import { resolveViApiBase } from '../lib/videoInterviewPolicy';

export class ViApiError extends Error {
  readonly status: number;
  readonly code: ViErrorCode;
  constructor(status: number, code: ViErrorCode, message?: string) {
    super(message ?? `Video interview request failed (${status} ${code})`);
    this.name = 'ViApiError';
    this.status = status;
    this.code = code;
  }
}

function viApiBase(): string {
  return resolveViApiBase({
    VITE_VI_API_BASE: import.meta.env.VITE_VI_API_BASE as string | undefined,
    VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
    VITE_USE_EMULATOR: import.meta.env.VITE_USE_EMULATOR as string | undefined,
  });
}

const VI_ERROR_CODES: readonly ViErrorCode[] = [
  'unauthorized', 'cancelled', 'expired', 'already_submitted', 'invalid_request', 'unknown_question',
  'invalid_mime', 'tampered', 'retry_not_allowed', 'upload_missing', 'attempts_exhausted', 'rate_limited',
  'complete_failed', 'server_error', 'attempts_remaining',
];

function isViErrorCode(value: unknown): value is ViErrorCode {
  return typeof value === 'string' && (VI_ERROR_CODES as readonly string[]).includes(value);
}

/** The token goes in the header, never the query string (03 "Auth model"). */
async function tokenRequest<T>(path: string, token: string, body?: unknown): Promise<T> {
  // Outside the try: a missing project id is a configuration error, thrown
  // as itself, never dressed up as a network failure the recorder retries.
  const base = viApiBase();
  let res: Response;
  try {
    res = await fetch(`${base}/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // N7: the page path holds the raw token; never send it as a Referer.
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    // Network failure: status 0, so the recorder can tell it from a server refusal.
    throw new ViApiError(0, 'server_error', `Could not reach the video interview service: ${(err as Error).message}`);
  }
  if (res.ok) {
    try {
      return (await res.json()) as T;
    } catch {
      // A 200 that is not JSON (a captive portal or proxy page) is a server
      // error with the real status, not a raw SyntaxError.
      throw new ViApiError(res.status, 'server_error', 'The video interview service sent an unreadable reply.');
    }
  }
  let code: ViErrorCode = 'server_error';
  try {
    const payload: unknown = await res.json();
    if (payload && typeof payload === 'object' && 'error' in payload && isViErrorCode(payload.error)) code = payload.error;
  } catch {
    // A non-JSON error body (a proxy's HTML page): keep 'server_error' and the status.
    code = 'server_error';
  }
  throw new ViApiError(res.status, code);
}

export function viGetSession(token: string): Promise<ViSessionResponse> {
  return tokenRequest<ViSessionResponse>('viSession', token);
}

export function viStartAnswer(token: string, req: ViStartAnswerRequest): Promise<ViStartAnswerResponse> {
  return tokenRequest<ViStartAnswerResponse>('viStartAnswer', token, req);
}

export function viFinalizeAnswer(token: string, req: ViFinalizeAnswerRequest): Promise<ViFinalizeAnswerResponse> {
  return tokenRequest<ViFinalizeAnswerResponse>('viFinalizeAnswer', token, req);
}

/** AC-19: move on from a question whose attempts are all used; may submit the interview as partial. */
export function viSkipQuestion(token: string, req: ViSkipQuestionRequest): Promise<ViSkipQuestionResponse> {
  return tokenRequest<ViSkipQuestionResponse>('viSkipQuestion', token, req);
}
