import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { cn } from '../../lib/utils';

/**
 * Candidate detail route for an application, by the viewer's role (URL
 * segments as declared in App.tsx). Admin reuses the recruiter's page under
 * /admin (HF5). Candidates never see other candidates, so they get null.
 */
export function candidateDetailPath(role: string | undefined, applicationId: string): string | null {
  if (!applicationId) return null;
  if (role === 'recruiter') return `/recruiter/candidate-detail/${applicationId}`;
  if (role === 'hiring-manager') return `/hiring/candidate-detail/${applicationId}`;
  if (role === 'admin') return `/admin/candidate-detail/${applicationId}`;
  return null;
}

interface CandidateNameLinkProps {
  /** The Application id: candidate detail is per application. */
  applicationId: string;
  name: string;
  className?: string;
  /**
   * Router state for the detail page. Defaults to `{ returnTo: <this page> }`
   * so the detail page's Back returns to whichever list the name was clicked on.
   */
  state?: unknown;
}

/**
 * A candidate's name in a staff list, linking to that application's detail
 * page (client request C5). Falls back to plain text where the viewer has no
 * detail route, so it is safe to drop into any shared list.
 */
export function CandidateNameLink({ applicationId, name, className, state }: CandidateNameLinkProps) {
  const { user } = useAuth();
  const location = useLocation();
  const to = candidateDetailPath(user?.role, applicationId);
  if (!to) return <span className={className}>{name}</span>;
  return (
    <Link
      to={to}
      state={state ?? { returnTo: `${location.pathname}${location.search}` }}
      // Some rows/cards are themselves clickable; the name should only navigate.
      onClick={(e) => e.stopPropagation()}
      className={cn(className, 'hover:text-autumn-primary hover:underline underline-offset-2')}
    >
      {name}
    </Link>
  );
}
