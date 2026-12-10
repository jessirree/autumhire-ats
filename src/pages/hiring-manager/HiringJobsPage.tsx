import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Briefcase } from 'lucide-react';
import { DutyBanner } from '../../components/ats/DutyBanner';
import { StatusBadge } from '../../components/ats/StatusBadge';
import { useAuth } from '../../context/AuthContext';
import { Job, getJobsInScope } from '../../services/jobService';
import { getApplicationsForJob } from '../../services/applicationService';

interface JobRow {
  job: Job;
  /** Candidates waiting on the HM (longlisted + shortlisted); null when the count could not be loaded. */
  toReview: number | null;
  total: number | null;
}

/**
 * SEC-3 Q1 (I5): the hiring manager's jobs list, /hiring/jobs. Lists the
 * jobs whose hiring team includes them (the requisition's HM is always on
 * it). Each job opens the read-only job page (I4.1) with its candidates.
 */
export function HiringJobsPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<JobRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [countErrors, setCountErrors] = useState(0);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const jobs = await getJobsInScope(user.id);
        let failed = 0;
        const counted = await Promise.all(
          jobs.map(async (job): Promise<JobRow> => {
            try {
              const apps = (await getApplicationsForJob(job.id)).filter((a) => !a.archived);
              return {
                job,
                total: apps.length,
                toReview: apps.filter((a) => a.status === 'longlisted' || a.status === 'shortlisted').length,
              };
            } catch (err: unknown) {
              console.warn(`Could not count candidates for ${job.id}`, err);
              failed += 1;
              return { job, total: null, toReview: null };
            }
          })
        );
        if (!cancelled) {
          setRows(counted);
          setCountErrors(failed);
        }
      } catch (err: unknown) {
        console.error('Failed to load your jobs', err);
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load your jobs.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  return (
    <div className="p-8 h-full flex flex-col overflow-y-auto">
      <DutyBanner>
        Your duty here: follow the jobs you are on the hiring team for, and open each one to review its
        longlisted and shortlisted candidates.
      </DutyBanner>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-foreground">My Jobs</h1>
        <p className="text-muted-foreground">Jobs whose hiring team includes you</p>
      </div>

      {loading && <p className="text-muted-foreground">Loading your jobs…</p>}
      {error && (
        <div role="alert" className="bg-card rounded-lg border border-border p-6 text-autumn-red">
          {error}
        </div>
      )}
      {countErrors > 0 && (
        <p role="alert" className="mb-4 text-sm text-autumn-red">
          Candidate counts could not be loaded for {countErrors} job{countErrors === 1 ? '' : 's'}.
        </p>
      )}

      {!loading && !error && rows.length === 0 && (
        <div className="bg-card rounded-lg border border-border p-12 text-center text-muted-foreground">
          <Briefcase className="size-10 mx-auto mb-3 opacity-40" />
          <p className="text-lg font-medium text-foreground">No jobs yet</p>
          <p className="text-sm mt-1">
            You will see a job here once a recruiter adds you to its hiring team, or publishes a job from a
            requisition you raised or confirmed.
          </p>
        </div>
      )}

      {!loading && rows.length > 0 && (
        <div className="bg-card rounded-lg border border-border overflow-hidden">
          <table className="w-full text-sm" aria-label="My jobs">
            <thead className="bg-muted text-muted-foreground text-left">
              <tr>
                <th className="px-4 py-3 font-medium">Job</th>
                <th className="px-4 py-3 font-medium">Reference</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Closing date</th>
                <th className="px-4 py-3 font-medium text-right">To review</th>
                <th className="px-4 py-3 font-medium text-right">Candidates</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ job, toReview, total }) => (
                <tr key={job.id} className="border-t border-border">
                  <td className="px-4 py-3">
                    <Link
                      to={`/hiring/jobs/${job.id}`}
                      state={{ returnTo: '/hiring/jobs' }}
                      className="font-medium text-autumn-primary hover:underline"
                    >
                      {job.title || job.id}
                    </Link>
                    {job.department && <div className="text-xs text-muted-foreground">{job.department}</div>}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{job.referenceNumber || job.id}</td>
                  <td className="px-4 py-3">
                    <StatusBadge status={job.status.toLowerCase()} label={job.status} size="sm" />
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{job.closingDate || '—'}</td>
                  <td className="px-4 py-3 text-right font-medium">{toReview ?? '—'}</td>
                  <td className="px-4 py-3 text-right text-muted-foreground">{total ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
