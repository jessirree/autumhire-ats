import { httpsCallable } from 'firebase/functions';
import { functions } from '../lib/firebase';

export interface ShareProfilesInput {
  applicationIds: string[];
  recipients: string[];
  note?: string;
}

export type ShareSkipReason = 'too-large' | 'missing' | 'unavailable';

export interface ShareProfilesResult {
  shareId: string;
  /** 'skipped' when the server's mail switch (MAIL_ENABLED) is off: nothing was sent. */
  status: 'sent' | 'skipped';
  attached: string[];
  skipped: { filename: string; reason: ShareSkipReason }[];
}

/** Mirrors MAX_APPLICATIONS in functions/shareProfiles.js, so the limit shows before sending. */
export const MAX_SHARE_CANDIDATES = 25;

export const SHARE_SKIP_REASON_LABELS: Record<ShareSkipReason, string> = {
  'too-large': 'over the 15 MB attachment limit',
  missing: 'file not found',
  unavailable: 'not a stored candidate document',
};

/**
 * I4.3 (C9, LL-9): "Send via Autumhire". The shareCandidateProfiles Cloud
 * Function emails the profiles with their CV, cover letter and other
 * documents attached (read with the Admin SDK; no document link is ever put
 * in the email), records the share in ProfileShares and writes one audit
 * entry per application. Staff only, checked on the server by role claim.
 * Errors are thrown with the server's message for the caller to show.
 */
export async function shareProfilesViaAutumhire(input: ShareProfilesInput): Promise<ShareProfilesResult> {
  const callable = httpsCallable<ShareProfilesInput, ShareProfilesResult>(functions, 'shareCandidateProfiles');
  const result = await callable(input);
  return result.data;
}

/** "a@x.com, b@y.com; c@z.com" → addresses, split on commas, semicolons, spaces or new lines. */
export function parseRecipients(text: string): { valid: string[]; invalid: string[] } {
  const parts = text.split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const p of parts) (/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(p) ? valid : invalid).push(p);
  return { valid: [...new Set(valid.map((v) => v.toLowerCase()))], invalid };
}
