import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { candidateDetailPath } from '../../components/ats/CandidateNameLink';
import { jobViewPath } from './JobViewPage';
import { toast } from 'sonner';
import { ArrowLeft, Mail, Phone, MapPin, FileText, Download, Eye, Star, Save, UserCheck, Calendar, CheckCircle2, XCircle, MessageSquare, Send, Share2, ClipboardCopy, Briefcase, ExternalLink } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { promptText } from '../../components/ui/confirm-dialog';
import { shareCandidateProfileByEmail, copyFullCandidateSummary } from '../../lib/shareCandidateProfile';
import { ShareProfilesDialog } from '../../components/ats/ShareProfilesDialog';
import { StatusBadge } from '../../components/ats/StatusBadge';
import { DutyBanner } from '../../components/ats/DutyBanner';
import { useAuth } from '../../context/AuthContext';
import {
  Application,
  ApplicationStatus,
  PanelComment,
  PanelRating,
  RATING_LABELS,
  ScreeningAnswer,
  getApplicationById,
  getApplicationsByCandidate,
  updateApplicationStatus,
  setAnswerScores,
  addPanelComment,
  getPanelComments,
  getPanelRatings,
} from '../../services/applicationService';
import { BioData, getBioData } from '../../services/bioDataService';
import { downloadUrlAs } from '../../lib/downloadBlob';
import { formatAnswerForDisplay } from '../../lib/answerFormat';
import { candidateDocumentFileName, type CandidateDocumentKind } from '../../lib/documentFileName';
import { Interview, getInterviewsForCandidate } from '../../services/interviewService';
import { formatPanelAverage, panelAverage } from '../../lib/interviewPanel';
import {
  ReferenceCheck,
  createReferenceCheck,
  getReferenceChecks,
  recordReferenceResponse,
} from '../../services/offerService';
import { Job, getJobById } from '../../services/jobService';
import { CandidateProfile, getCandidateProfile } from '../../services/profileService';
import { computeMatch, MatchResult } from '../../lib/matching';
import { MATCHING_ENABLED } from '../../config/features';
import {
  canManageReferenceChecks,
  canRescoreAnswers,
  isRecruiterOrAdmin,
  statusMovesFor,
} from '../../lib/permissions';

/** A document row on this page: display name/type plus which kind it is, for the download file name. */
interface CandidateDocumentItem {
  name: string;
  type: string;
  url: string;
  doc: CandidateDocumentKind;
}

interface CandidateDetailProps {
  candidateId: string; // application document id
  onBack: () => void;
}

export function CandidateDetail({ candidateId, onBack }: CandidateDetailProps) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [application, setApplication] = useState<Application | null>(null);
  const [otherApplications, setOtherApplications] = useState<Application[]>([]);
  const [interviews, setInterviews] = useState<Interview[]>([]);
  const [comments, setComments] = useState<PanelComment[]>([]);
  const [panelRatings, setPanelRatings] = useState<PanelRating[]>([]);
  const [loading, setLoading] = useState(true);
  // Set when the application could not be read (an HM outside the job's
  // hiring team gets a permission error, SEC-3 Q7), or the rest of the page failed.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [newScore, setNewScore] = useState<number>(0);
  const [editedAnswers, setEditedAnswers] = useState<ScreeningAnswer[]>([]);
  const [notes, setNotes] = useState('');
  const [referenceChecks, setReferenceChecks] = useState<ReferenceCheck[]>([]);
  const [showRefForm, setShowRefForm] = useState(false);
  const [refForm, setRefForm] = useState({ name: '', email: '', organization: '', relationship: '' });
  const [previewDoc, setPreviewDoc] = useState<{ name: string; url: string } | null>(null);
  // I4.3 (C9, LL-9): Send via Autumhire, with the documents attached.
  const [shareOpen, setShareOpen] = useState(false);
  const [bioData, setBioData] = useState<BioData | null>(null);
  // Candidate-matching spec §2.4: the per-criterion breakdown needs the
  // job's requirements/linked questions and the candidate's current
  // capability profile, neither of which is denormalized onto Application.
  const [matchJob, setMatchJob] = useState<Job | null>(null);
  // The application's job, for its questions' types (a date answer is
  // shown formatted, C4). Loaded regardless of MATCHING_ENABLED.
  const [job, setJob] = useState<Job | null>(null);
  const [matchProfile, setMatchProfile] = useState<CandidateProfile | null>(null);

  useEffect(() => {
    (async () => {
      let app: Application | null = null;
      try {
        app = await getApplicationById(candidateId);
      } catch (err: unknown) {
        console.error('Failed to load candidate', err);
        const denied = (err as { code?: string } | null)?.code === 'permission-denied';
        setLoadError(
          denied
            ? "You can't open this candidate: you are not on the hiring team for their job."
            : err instanceof Error ? err.message : 'Failed to load this candidate.'
        );
        setLoading(false);
        return;
      }
      try {
        setApplication(app);
        if (app) {
          setNewScore(app.prescreenScore);
          setEditedAnswers(app.answers ?? []);
          const [ivs, cms, refs, allApps, ratings, job, profile] = await Promise.all([
            // Panel scores, consensus notes and result are shown (and shared): both.
            getInterviewsForCandidate(app.candidateId, { scores: true, staffDetails: true }),
            getPanelComments(app.id),
            getReferenceChecks(app.id),
            // SEC-3 Q7: an HM may only list a job's applications, not a
            // candidate's across jobs, so the "other applications" list is
            // for recruiters and admins.
            isRecruiterOrAdmin(user?.role) ? getApplicationsByCandidate(app.candidateId) : Promise.resolve([]),
            getPanelRatings(app.id),
            // Question types for answer display (C4); also feeds the match
            // breakdown when matching is enabled. getJobById returns null
            // rather than throwing, so answers then show unformatted.
            getJobById(app.jobId),
            MATCHING_ENABLED ? getCandidateProfile(app.candidateId) : Promise.resolve(null),
          ]);
          setInterviews(ivs.filter((iv) => iv.applicationId === app.id));
          setComments(cms);
          setPanelRatings(ratings);
          setReferenceChecks(refs);
          setOtherApplications(allApps.filter((a) => a.id !== app!.id));
          setBioData(await getBioData(app.id));
          setJob(job);
          setMatchJob(MATCHING_ENABLED ? job : null);
          setMatchProfile(profile);
        }
      } catch (err: unknown) {
        console.error('Failed to load candidate', err);
        setLoadError(
          `Some of this candidate's details could not be loaded: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setLoading(false);
      }
    })();
  }, [candidateId, user?.role]);

  const match: MatchResult | null =
    application && matchJob
      ? computeMatch(
          {
            minYearsExperience: matchJob.minYearsExperience,
            minEducation: matchJob.minEducation,
            requiredSkillIds: matchJob.requiredSkillIds,
            workAuthorizationRequired: matchJob.workAuthorizationRequired,
          },
          matchProfile ?? {},
          matchJob.questions ?? [],
          application.answers ?? []
        )
      : null;

  const handleUpdateScore = async () => {
    if (!application || !user) return;
    // newScore may be the auto-recomputed sum of editedAnswers, or a value
    // the recruiter typed over it manually — either way it's what gets
    // saved as the total, same as before per-answer editing existed.
    await setAnswerScores(application.id, editedAnswers, newScore, user);
    setApplication({ ...application, prescreenScore: newScore, answers: editedAnswers });
  };

  const handleAnswerScoreChange = (index: number, score: number) => {
    setEditedAnswers((prev) => {
      const next = prev.map((a, i) => (i === index ? { ...a, score } : a));
      setNewScore(next.reduce((sum, a) => sum + (a.score ?? 0), 0));
      return next;
    });
  };

  const handleUpdateStatus = async (status: ApplicationStatus) => {
    if (!application || !user) return;
    try {
      // H2: every transition here now notifies the candidate — this page's
      // status buttons (Longlist, Shortlist, Interview, Offer, Reject) had
      // no more specific notification following them, so suppressing all
      // but 'rejected' left the others silent.
      await updateApplicationStatus(application, status, user, undefined, true);
      setApplication({ ...application, status });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update status.');
    }
  };

  const handleSaveNote = async () => {
    if (!application || !user || !notes.trim()) return;
    await addPanelComment(application.id, user, notes.trim(), 'screening');
    setComments(await getPanelComments(application.id));
    setNotes('');
  };

  const handleCreateReferenceCheck = async () => {
    if (!application || !user) return;
    if (!refForm.name.trim() || !refForm.email.trim()) {
      toast.error('Referee name and email are required.');
      return;
    }
    await createReferenceCheck(application, { ...refForm }, user);
    setReferenceChecks(await getReferenceChecks(application.id));
    setRefForm({ name: '', email: '', organization: '', relationship: '' });
    setShowRefForm(false);
  };

  const handleRecordResponse = async (check: ReferenceCheck) => {
    const response = await promptText({ title: `Record the response from ${check.referee.name}:`, defaultValue: check.response || '' });
    if (response?.trim() && application) {
      await recordReferenceResponse(check.id, response.trim());
      setReferenceChecks(await getReferenceChecks(application.id));
    }
  };

  const handleShareByEmail = () => {
    if (!application) return;
    shareCandidateProfileByEmail(application, interviews, job?.questions ?? []);
  };

  // Fetched and saved via downloadUrlAs (a plain <a download> is ignored for
  // cross-origin Storage URLs). Same naming as the bulk zip (C10 / LL-10):
  // "{Candidate Name} - CV.pdf".
  const handleDownloadDocument = async (docItem: CandidateDocumentItem) => {
    if (!application) return;
    try {
      await downloadUrlAs(docItem.url, candidateDocumentFileName(application.candidateName, docItem.doc, docItem.name));
    } catch (err: any) {
      toast.error(err?.message || 'Failed to download document.');
    }
  };

  const handleCopyFullSummary = async () => {
    if (!application) return;
    const ok = await copyFullCandidateSummary(application, interviews, job?.questions ?? []);
    if (ok) toast.success('Full candidate summary copied to clipboard.');
    else toast.error('Could not access the clipboard. Try the email option instead.');
  };

  if (loading) return <div className="p-8">Loading candidate details...</div>;
  if (!application && loadError) {
    return (
      <div className="p-8">
        <p role="alert" className="text-autumn-red mb-2">{loadError}</p>
        <button onClick={onBack} className="text-blue-600 underline">Back</button>
      </div>
    );
  }
  if (!application) {
    return (
      <div className="p-8">
        Candidate not found. <button onClick={onBack} className="text-blue-600 underline">Back</button>
      </div>
    );
  }

  const documents: CandidateDocumentItem[] = [];
  if (application.cvUrl) documents.push({ name: application.cvFileName || 'CV', type: 'Resume', url: application.cvUrl, doc: { kind: 'cv' } });
  if (application.coverLetterUrl) documents.push({ name: application.coverLetterFileName || 'Cover letter', type: 'Cover Letter', url: application.coverLetterUrl, doc: { kind: 'coverLetter' } });
  (application.otherDocsUrls ?? []).forEach((d, i) => documents.push({ name: d.name, type: 'Other', url: d.url, doc: { kind: 'other', index: i + 1 } }));

  return (
    <div className="p-8">
      {user?.role === 'hiring-manager' && (
        <DutyBanner>
          Your duty here: review this candidate's profile, screening results, and interview history, add
          your comments, and shortlist or reject them on jobs whose hiring team you are on. Offer decisions
          are made on the Offer Approvals page.
        </DutyBanner>
      )}
      {loadError && (
        <p role="alert" className="mb-4 text-sm text-autumn-red">{loadError}</p>
      )}
      <div className="flex items-center justify-between mb-6">
        <button onClick={onBack} className="flex items-center gap-2 text-gray-600 hover:text-gray-900">
          <ArrowLeft className="size-4" />
          Back to Applications
        </button>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            // I4.1 (C6, LL-3): the read-only job page for every staff role,
            // not the editor (which bounced hiring managers off its route guard).
            onClick={() => {
              const to = jobViewPath(user?.role, application.jobId);
              if (to) navigate(to, { state: { returnTo: `${location.pathname}${location.search}` } });
            }}
          >
            <Briefcase className="size-4" /> View Job Specification
          </Button>
          <Button size="sm" className="gap-2 bg-autumn-primary text-white hover:bg-autumn-dark" onClick={() => setShareOpen(true)}>
            <Send className="size-4" /> Send via Autumhire
          </Button>
          {/* Summary only: a mailto: draft cannot carry attachments and is
              cut at about 2,000 characters, so it holds no documents. */}
          <Button variant="outline" size="sm" className="gap-2" onClick={handleShareByEmail} title="Opens your mail app with a short summary, no documents">
            <Share2 className="size-4" /> Email summary
          </Button>
          <Button variant="outline" size="sm" className="gap-2" onClick={handleCopyFullSummary}>
            <ClipboardCopy className="size-4" /> Copy Full Summary
          </Button>
          <ShareProfilesDialog
            open={shareOpen}
            onOpenChange={setShareOpen}
            applications={[{ id: application.id, candidateName: application.candidateName }]}
          />
        </div>
      </div>

      {/* Candidate Header */}
      <div className="bg-white rounded-lg border border-gray-200 p-6 mb-6">
        <div className="flex items-start justify-between">
          <div className="flex items-start gap-4">
            <div className="size-16 bg-blue-100 text-blue-700 rounded-full flex items-center justify-center text-2xl font-medium">
              {application.candidateName.charAt(0)}
            </div>
            <div>
              <h1 className="text-2xl font-semibold mb-2">{application.candidateName}</h1>
              <p className="text-gray-600 mb-3">
                Applied for <span className="font-medium">{application.jobTitle}</span> • {application.department}
              </p>
              <div className="flex flex-wrap items-center gap-4 text-sm text-gray-600">
                <span className="flex items-center gap-1.5">
                  <Mail className="size-4" />
                  {application.email}
                </span>
                {application.phone && (
                  <span className="flex items-center gap-1.5">
                    <Phone className="size-4" />
                    {application.phone}
                  </span>
                )}
                <span className="flex items-center gap-1.5">
                  <MapPin className="size-4" />
                  {[application.city, application.country].filter(Boolean).join(', ') || '—'}
                </span>
                {application.isInternal && <StatusBadge status="Internal" size="sm" />}
                {application.workedHereBefore && <span className="text-xs bg-purple-50 text-purple-700 px-2 py-0.5 rounded-full font-medium">Ex-employee</span>}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-right mr-4">
              <p className="text-sm text-gray-600 mb-1">Screening Score</p>
              <div className="flex items-center gap-2">
                <Star className="size-5 text-yellow-400 fill-yellow-400" />
                <span className="text-2xl font-semibold">{application.prescreenScore}</span>
              </div>
            </div>
            {/* Alongside, never replacing, the screening score above — candidate-matching spec §2.4.
                Gated by MATCHING_ENABLED (client decision 2026-10-15). */}
            {MATCHING_ENABLED && (
              <div className="text-right mr-4">
                <p className="text-sm text-gray-600 mb-1">Match Score</p>
                {match?.score == null ? (
                  <span className="text-sm text-gray-400 italic">Not assessed</span>
                ) : (
                  <div className="flex items-center gap-2">
                    <Briefcase className="size-5 text-blue-400" />
                    <span className="text-2xl font-semibold">{match.score}</span>
                  </div>
                )}
                {match?.hardCriterion.status === 'unmet' && (
                  <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full text-xs font-medium bg-red-50 text-red-700 border border-red-200">
                    Work auth flagged
                  </span>
                )}
              </div>
            )}
            <StatusBadge status={application.status} />
          </div>
        </div>

        {/* Pipeline Actions. SEC-3 M14 (I5): only the moves this role may make.
            An HM: Shortlist a longlisted candidate, Reject a longlisted or
            shortlisted one. Recruiters and admins: every button, as before. */}
        {(() => {
          const moves = statusMovesFor(user?.role, application.status);
          const full = isRecruiterOrAdmin(user?.role);
          if (moves.length === 0) {
            return (
              <p className="mt-6 pt-6 border-t border-gray-100 text-sm text-muted-foreground">
                No status changes are available to you at this stage.
              </p>
            );
          }
          return (
            <div className="mt-6 pt-6 border-t border-gray-100 flex flex-wrap gap-3">
              {moves.includes('longlisted') && (
                <Button className="bg-blue-50 text-blue-700 hover:bg-blue-100 shadow-none border-0" onClick={() => handleUpdateStatus('longlisted')}>
                  <UserCheck className="size-4 mr-2" /> Move to Longlist
                </Button>
              )}
              {moves.includes('shortlisted') && (
                <Button className="bg-amber-50 text-amber-700 hover:bg-amber-100 shadow-none border-0" onClick={() => handleUpdateStatus('shortlisted')}>
                  <Star className="size-4 mr-2" /> Shortlist
                </Button>
              )}
              {full && moves.includes('interview') && (
                <Button
                  className="bg-purple-50 text-purple-700 hover:bg-purple-100 shadow-none border-0"
                  onClick={() => navigate('/recruiter/interviews', { state: { scheduleForApplicationId: application.id } })}
                >
                  <Calendar className="size-4 mr-2" /> Move to Interview
                </Button>
              )}
              {moves.includes('offer') && (
                <Button className="bg-green-50 text-green-700 hover:bg-green-100 shadow-none border-0" onClick={() => handleUpdateStatus('offer')}>
                  <CheckCircle2 className="size-4 mr-2" /> Make Offer
                </Button>
              )}
              <div className="flex-1"></div>
              {moves.includes('rejected') && (
                <Button variant="outline" className="text-red-600 hover:text-red-700 hover:bg-red-50 border-red-100" onClick={() => handleUpdateStatus('rejected')}>
                  <XCircle className="size-4 mr-2" /> Reject
                </Button>
              )}
            </div>
          );
        })()}
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Overview & Documents */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4">Candidate Overview</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
              <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                <h3 className="text-xs uppercase font-bold text-gray-400 mb-1">Gender</h3>
                <p className="font-medium text-gray-900 capitalize">{application.gender || '—'}</p>
              </div>
              <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                <h3 className="text-xs uppercase font-bold text-gray-400 mb-1">Nationality</h3>
                <p className="font-medium text-gray-900">{application.nationality || '—'}</p>
              </div>
              <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                <h3 className="text-xs uppercase font-bold text-gray-400 mb-1">Date of Birth</h3>
                <p className="font-medium text-gray-900">{application.dateOfBirth || '—'}</p>
              </div>
              <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                <h3 className="text-xs uppercase font-bold text-gray-400 mb-1">Source</h3>
                <p className="font-medium text-gray-900 capitalize">{application.source || '—'}</p>
              </div>
              {bioData && (
                <>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <h3 className="text-xs uppercase font-bold text-gray-400 mb-1">National ID / Passport</h3>
                    <p className="font-medium text-gray-900">{bioData.nationalId}</p>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <h3 className="text-xs uppercase font-bold text-gray-400 mb-1">Postal Address</h3>
                    <p className="font-medium text-gray-900">{bioData.postalAddress}</p>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Documents */}
          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4 flex items-center gap-2">
              <FileText className="size-5 text-gray-400" />
              Documents
            </h2>
            {documents.length === 0 && <p className="text-sm text-gray-500">No documents uploaded.</p>}
            <div className="space-y-3">
              {documents.map((docItem, index) => (
                <div key={index} className="flex items-center justify-between bg-gray-50 border border-gray-100 rounded-lg p-4">
                  <div>
                    <p className="font-medium text-gray-900 text-sm">{docItem.name}</p>
                    <p className="text-xs text-gray-500">{docItem.type}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {docItem.name.toLowerCase().endsWith('.pdf') && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-2"
                        onClick={() => setPreviewDoc({ name: docItem.name, url: docItem.url })}
                      >
                        <Eye className="size-4" /> Preview
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-2"
                      onClick={() => handleDownloadDocument(docItem)}
                    >
                      <Download className="size-4" /> Download
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Other applications by this candidate */}
          {otherApplications.length > 0 && (
            <div className="bg-white rounded-lg border border-gray-200 p-6">
              <h2 className="text-lg font-bold text-gray-900 mb-4">Other Applications by This Candidate</h2>
              <div className="space-y-3">
                {otherApplications.map((a) => (
                  <button
                    key={a.id}
                    // Role-aware: admins open this page under /admin (HF5).
                    onClick={() => navigate(candidateDetailPath(user?.role, a.id) ?? `/recruiter/candidate-detail/${a.id}`, { state: location.state })}
                    className="w-full flex items-center justify-between bg-gray-50 border border-gray-100 rounded-lg p-4 text-left hover:border-gray-300 transition-colors"
                  >
                    <div>
                      <p className="font-medium text-gray-900 text-sm">{a.jobTitle}</p>
                      <p className="text-xs text-gray-500">{a.department}</p>
                    </div>
                    <StatusBadge status={a.status} size="sm" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Status history */}
          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4">Status History</h2>
            <div className="space-y-3">
              {(application.statusHistory ?? []).map((entry, index) => (
                <div key={index} className="flex items-center gap-3 text-sm">
                  <StatusBadge status={entry.status} size="sm" />
                  <span className="text-gray-600">by {entry.byName}</span>
                  {entry.comment && <span className="text-gray-400 italic">“{entry.comment}”</span>}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: Screening & Notes & Interviews */}
        <div className="space-y-6">
          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <div className="flex items-center justify-between mb-4 border-b border-gray-100 pb-4">
              <h2 className="text-lg font-bold text-gray-900">Screening Results</h2>
              {/* SEC-3 M16 (I5): re-scoring is the recruiter's long-listing step. */}
              {!canRescoreAnswers(user?.role) ? (
                <span className="text-sm font-bold text-foreground" aria-label="Screening score">{application.prescreenScore}</span>
              ) : (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  value={newScore}
                  onChange={(e) => setNewScore(Number(e.target.value))}
                  className="w-16 px-2 py-1 text-sm border border-gray-200 rounded focus:border-blue-500 outline-none font-bold text-center"
                  min="0"
                />
                <Button onClick={handleUpdateScore} size="sm" variant="outline" className="h-8 px-2" title="Save score">
                  <Save className="size-4" />
                </Button>
              </div>
              )}
            </div>

            <div className="space-y-4">
              {editedAnswers.length === 0 && (
                <p className="text-sm text-gray-500">No pre-screening questions for this job.</p>
              )}
              {editedAnswers.map((item, index) => (
                <div key={index} className="bg-gray-50/50 p-3 rounded-lg border border-gray-100">
                  <div className="flex justify-between items-start mb-1 gap-2">
                    <h4 className="font-semibold text-gray-800 text-sm leading-tight">{item.question}</h4>
                    {item.score !== undefined && !canRescoreAnswers(user?.role) && (
                      <span className="text-xs font-bold text-blue-600 shrink-0">{item.score} pts</span>
                    )}
                    {item.score !== undefined && canRescoreAnswers(user?.role) && (
                      <div className="flex items-center gap-1 shrink-0">
                        <input
                          type="number"
                          value={item.score}
                          onChange={(e) => handleAnswerScoreChange(index, Number(e.target.value))}
                          className="w-14 px-1.5 py-0.5 text-xs font-bold text-blue-600 bg-blue-50 border border-blue-100 rounded text-center"
                          min="0"
                          title="Edit this answer's points — the total above recomputes automatically"
                        />
                        <span className="text-xs text-blue-600">pts</span>
                      </div>
                    )}
                  </div>
                  <p className="text-gray-600 text-sm mt-2">
                    {formatAnswerForDisplay(job?.questions?.find((q) => q.id === item.questionId)?.type, item.answer) || '—'}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* Candidate-matching spec §2.4: required vs existing, line by line — "a recruiter has to be able to see why someone scored what they did", never just the number above.
              Gated by MATCHING_ENABLED (client decision 2026-10-15) — the whole panel, not just its contents, since matchJob is never fetched while gated and would otherwise show "Loading…" forever. */}
          {MATCHING_ENABLED && (
          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4 flex items-center gap-2">
              <Briefcase className="size-5 text-gray-400" />
              Match Breakdown
            </h2>
            {!matchJob ? (
              <p className="text-sm text-gray-500">Loading…</p>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between bg-gray-50/50 p-3 rounded-lg border border-gray-100">
                  <div>
                    <p className="font-semibold text-gray-800 text-sm">Work authorisation</p>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {match?.hardCriterion.status === 'not-required'
                        ? 'Not required for this role'
                        : match?.hardCriterion.status === 'not-assessed'
                          ? 'No linked screening question answered — not assessed'
                          : match?.hardCriterion.status === 'met'
                            ? 'Candidate confirmed'
                            : 'Candidate indicated they do not have it'}
                    </p>
                  </div>
                  {match?.hardCriterion.status === 'unmet' ? (
                    <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-red-50 text-red-700 border border-red-200 shrink-0">
                      Flagged
                    </span>
                  ) : match?.hardCriterion.status === 'met' ? (
                    <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-green-50 text-green-700 border border-green-200 shrink-0">
                      Met
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-500 shrink-0">
                      Not assessed
                    </span>
                  )}
                </div>
                {match?.gradientCriteria.map((c) => (
                  <div key={c.key} className="bg-gray-50/50 p-3 rounded-lg border border-gray-100">
                    <div className="flex items-center justify-between mb-1">
                      <p className="font-semibold text-gray-800 text-sm">{c.label}</p>
                      {c.assessed ? (
                        <span className="text-sm font-bold text-gray-700">{c.subScore}/100</span>
                      ) : (
                        <span className="text-xs font-medium text-gray-400 italic">Not assessed</span>
                      )}
                    </div>
                    <div className="flex justify-between text-xs text-gray-500">
                      <span>Required: {c.required}</span>
                      <span>Existing: {c.existing}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          )}

          {/* Panel ratings from shortlisting — read-only here, recruiters see the full breakdown unconditionally. */}
          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4 flex items-center gap-2">
              <Star className="size-5 text-gray-400" />
              Panel Ratings
            </h2>
            {panelRatings.length === 0 ? (
              <p className="text-sm text-gray-500">No panel ratings yet.</p>
            ) : (
              <>
                <div className="flex items-baseline gap-2 mb-4">
                  <span className="text-2xl font-semibold text-gray-900">
                    {(panelRatings.reduce((s, r) => s + r.score, 0) / panelRatings.length).toFixed(1)}
                  </span>
                  <span className="text-sm text-gray-500">from {panelRatings.length} panelist{panelRatings.length === 1 ? '' : 's'}</span>
                </div>
                <div className="space-y-2">
                  {panelRatings.map((r) => (
                    <div key={r.panelistId} className="flex items-center justify-between text-sm bg-gray-50 border border-gray-100 rounded-lg px-3 py-2">
                      <span className="font-medium text-gray-800">{r.panelistName}</span>
                      <span className="text-gray-600">{r.score} · {RATING_LABELS[r.score]}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4 flex items-center gap-2">
              <MessageSquare className="size-5 text-gray-400" />
              Notes & Comments
            </h2>
            <div className="space-y-3 mb-4 max-h-48 overflow-y-auto">
              {comments.map((c) => (
                <div key={c.id} className="bg-yellow-50/50 border border-yellow-100 rounded-lg p-3">
                  <p className="text-sm text-gray-700">{c.text}</p>
                  <p className="text-xs text-gray-400 mt-1">{c.authorName} • {c.stage}</p>
                </div>
              ))}
            </div>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full h-24 p-3 text-sm border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none resize-none mb-3 bg-yellow-50/30"
              placeholder="Add your notes about this candidate here..."
            />
            <Button className="w-full gap-2" onClick={handleSaveNote} disabled={!notes.trim()}>
              <Send className="size-4" /> Save Note
            </Button>
          </div>

          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4 flex items-center gap-2">
              <Calendar className="size-5 text-gray-400" />
              Interview History
            </h2>
            {interviews.length === 0 ? (
              <div className="text-center py-6 bg-gray-50 rounded-lg border border-dashed border-gray-200">
                <p className="text-sm text-gray-500">No interviews scheduled yet. Use the Interviews page to schedule one.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {interviews.map((iv) => (
                  <div key={iv.id} className="bg-gray-50 border border-gray-100 rounded-lg p-3 text-sm">
                    <div className="flex justify-between items-center mb-1">
                      <span className="font-medium text-gray-900">{new Date(iv.scheduledAt).toLocaleString()}</span>
                      <StatusBadge status={iv.status} size="sm" />
                    </div>
                    <p className="text-gray-500 text-xs">
                      {iv.mode} • Panel: {iv.panel.map((p) => p.name).join(', ') || '—'}
                      {' '}• Panel average: <span className="font-medium">{formatPanelAverage(panelAverage(iv.scores))}</span>
                      {iv.result && <> • Result: <span className="font-medium">{iv.result}</span></>}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Reference checks */}
          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                <UserCheck className="size-5 text-gray-400" />
                Reference Checks
              </h2>
              {/* SEC-3 M33 (I5): reference checks are the resourcing team's (REF-1). */}
              {canManageReferenceChecks(user?.role) && (
                <Button variant="outline" size="sm" onClick={() => setShowRefForm(!showRefForm)}>
                  {showRefForm ? 'Cancel' : 'Add Referee'}
                </Button>
              )}
            </div>

            {showRefForm && canManageReferenceChecks(user?.role) && (
              <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 mb-4 space-y-3">
                <input
                  type="text"
                  value={refForm.name}
                  onChange={(e) => setRefForm({ ...refForm, name: e.target.value })}
                  className="w-full p-2.5 text-sm border border-gray-200 rounded-lg outline-none"
                  placeholder="Referee name *"
                />
                <input
                  type="email"
                  value={refForm.email}
                  onChange={(e) => setRefForm({ ...refForm, email: e.target.value })}
                  className="w-full p-2.5 text-sm border border-gray-200 rounded-lg outline-none"
                  placeholder="Referee email *"
                />
                <input
                  type="text"
                  value={refForm.organization}
                  onChange={(e) => setRefForm({ ...refForm, organization: e.target.value })}
                  className="w-full p-2.5 text-sm border border-gray-200 rounded-lg outline-none"
                  placeholder="Organization"
                />
                <input
                  type="text"
                  value={refForm.relationship}
                  onChange={(e) => setRefForm({ ...refForm, relationship: e.target.value })}
                  className="w-full p-2.5 text-sm border border-gray-200 rounded-lg outline-none"
                  placeholder="Relationship (e.g. former manager)"
                />
                <Button className="w-full" size="sm" onClick={handleCreateReferenceCheck}>
                  Generate Reference Email
                </Button>
              </div>
            )}

            {/* Referees the candidate listed on their application */}
            {(application.referees ?? []).length > 0 && referenceChecks.length === 0 && !showRefForm && (
              <div className="mb-4">
                <p className="text-xs font-semibold text-gray-400 uppercase mb-2">Referees from application</p>
                {(application.referees ?? []).map((r, i) => (
                  <div key={i} className="flex items-center justify-between text-sm py-1.5">
                    <span className="text-gray-700">{r.name} <span className="text-gray-400">({r.email})</span></span>
                    <button
                      className="text-blue-600 hover:underline text-xs"
                      onClick={() => { setRefForm({ name: r.name, email: r.email, organization: r.organization || '', relationship: r.relationship || '' }); setShowRefForm(true); }}
                    >
                      Use
                    </button>
                  </div>
                ))}
              </div>
            )}

            {referenceChecks.length === 0 && !showRefForm ? (
              <p className="text-sm text-gray-500">No reference checks yet.</p>
            ) : (
              <div className="space-y-3">
                {referenceChecks.map((check) => (
                  <div key={check.id} className="bg-gray-50 border border-gray-100 rounded-lg p-3 text-sm">
                    <div className="flex justify-between items-center mb-1">
                      <span className="font-medium text-gray-900">{check.referee.name}</span>
                      <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${check.status === 'responded' ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'}`}>
                        {check.status === 'responded' ? 'Responded' : 'Awaiting response'}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mb-2">{check.referee.email}{check.referee.organization ? ` • ${check.referee.organization}` : ''}</p>
                    {check.response ? (
                      <p className="text-gray-700 text-xs bg-white border border-gray-100 rounded p-2 whitespace-pre-line">{check.response}</p>
                    ) : (
                      <div className="flex gap-2">
                        <a
                          className="text-blue-600 hover:underline text-xs"
                          href={`mailto:${check.referee.email}?subject=${encodeURIComponent(`Reference check — ${application.candidateName}`)}&body=${encodeURIComponent(check.emailBody)}`}
                        >
                          Open email draft
                        </a>
                        {canManageReferenceChecks(user?.role) && (
                          <button className="text-blue-600 hover:underline text-xs" onClick={() => handleRecordResponse(check)}>
                            Record response
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <Dialog open={!!previewDoc} onOpenChange={(open) => !open && setPreviewDoc(null)}>
        <DialogContent className="sm:max-w-4xl h-[85vh] flex flex-col">
          <DialogHeader>
            <div className="flex items-center justify-between gap-3 pr-8">
              <DialogTitle>{previewDoc?.name}</DialogTitle>
              {previewDoc && (
                <a
                  href={previewDoc.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-medium text-blue-600 hover:underline flex items-center gap-1 shrink-0"
                  title="Open in a new tab — needed to select/copy text out of the PDF"
                >
                  <ExternalLink className="size-3.5" /> Open in New Tab
                </a>
              )}
            </div>
          </DialogHeader>
          {previewDoc && (
            <iframe src={previewDoc.url} title={previewDoc.name} className="flex-1 w-full rounded-lg border border-gray-200" />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
