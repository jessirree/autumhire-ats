// I2.4: the one place the client builds an absolute link for a notification
// body (and so for the email the outbox sends from it).
//
// window.location.origin rather than a VITE_ constant: the link always
// points at the deployment the staff member is actually using (production,
// a Vercel preview, or the local preview build the flow suite runs), and
// there is no second copy of the base URL to keep in step with the
// Functions-side APP_BASE_URL. functions/interviewNotifications.js, which has
// no window, uses APP_BASE_URL instead.
export function appUrl(path: string): string {
  return `${window.location.origin}${path.startsWith('/') ? path : `/${path}`}`;
}

export const CANDIDATE_DASHBOARD_PATH = '/candidate/dashboard';

/**
 * Where a staff member sees their interviews. Admins have no interviews page
 * (App.tsx declares none under /admin), so their link is the admin dashboard.
 * Mirrored in functions/interviewNotifications.js's STAFF_INTERVIEWS_PATH.
 */
export function staffInterviewsPath(role: string | undefined): string {
  if (role === 'hiring-manager') return '/hiring/interviews';
  if (role === 'admin') return '/admin/dashboard';
  return '/recruiter/interviews';
}
