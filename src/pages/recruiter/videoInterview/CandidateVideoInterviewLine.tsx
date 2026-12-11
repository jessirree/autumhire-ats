// VI5.6: the "Video interview" line on CandidateDetail's Interview History:
// each invite for this application with its status (partial included) and a
// link to the review page. Shown only to staff who may see the job's
// candidates (recruiters, admins, an HM on the job's hiring team; M43). The
// query constrains jobId, so the rules can prove an HM's read is in scope.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Video } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { StatusBadge } from '../../../components/ats/StatusBadge';
import { useAuth } from '../../../context/AuthContext';
import { canSeeJobCandidates } from '../../../lib/permissions';
import { VIDEO_STATUS_LABELS, partialLabel, videoInterviewsBase } from '../../../lib/videoReview';
import { listVideoInterviewsForApplication, type VideoInterview } from '../../../services/videoInterviewService';

interface Props {
  jobId: string;
  applicationId: string;
  job: { hiringTeamIds?: string[]; hiringTeam?: { id: string }[] } | null;
}

export function CandidateVideoInterviewLine({ jobId, applicationId, job }: Props) {
  const { user } = useAuth();
  const allowed = !!job && canSeeJobCandidates(user?.role, user?.id, job);
  const [invites, setInvites] = useState<VideoInterview[]>([]);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    if (!allowed || !jobId || !applicationId) return;
    setError(false);
    listVideoInterviewsForApplication(jobId, applicationId)
      .then(setInvites)
      .catch((err) => {
        console.error('CandidateVideoInterviewLine: load failed', err);
        setError(true);
      });
  }, [allowed, jobId, applicationId]);

  useEffect(load, [load]);

  if (!allowed) return null;
  if (error) {
    return (
      <div className="mb-3 flex items-center gap-3 text-sm text-autumn-charcoal" role="alert">
        Video interviews could not be loaded.
        <Button variant="outline" size="sm" onClick={load}>Try again</Button>
      </div>
    );
  }
  if (invites.length === 0) return null;

  const base = videoInterviewsBase(user?.role);
  return (
    <div className="mb-3 space-y-2" data-testid="candidate-video-interviews">
      {invites.map((iv) => (
        <div key={iv.id} className="bg-muted border border-border rounded-lg p-3 text-sm flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-medium text-autumn-charcoal">
            <Video className="size-4 text-autumn-primary" />
            Video interview
          </span>
          <span className="flex items-center gap-3">
            <StatusBadge status={partialLabel(iv) ? 'partial' : iv.status} size="sm" label={partialLabel(iv) ?? VIDEO_STATUS_LABELS[iv.status]} />
            <Link to={`${base}/${iv.id}`} className="text-autumn-primary hover:underline font-medium" data-testid="candidate-video-review-link">
              Review
            </Link>
          </span>
        </div>
      ))}
    </div>
  );
}
