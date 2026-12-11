import { useState, useEffect, lazy, Suspense } from 'react';
import { toast } from 'sonner';
import { FileText, User, Search, Briefcase, Calendar, Clock, MapPin, Video, Phone } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { confirm, promptText } from '../../components/ui/confirm-dialog';
import { StatusBadge } from '../../components/ats/StatusBadge';
import { StatusTimeline } from '../../components/ats/StatusTimeline';
import { CandidateHeader } from '../../components/ats/CandidateHeader';
import { NotificationBell } from '../../components/ats/NotificationBell';
import { useAuth } from '../../context/AuthContext';
import { Application, getApplicationsByCandidate } from '../../services/applicationService';
import { BioData, getBioData, submitBioData } from '../../services/bioDataService';
import { Offer, getOffersForCandidate, respondToOffer } from '../../services/offerService';
import {
  CandidateInterviewView,
  getUpcomingInterviewsForCandidate,
  respondToInterview,
} from '../../services/interviewService';
import {
  CandidateProfile,
  getCandidateProfile,
  updateCandidateProfile,
  uploadProfileCv,
  deleteField,
} from '../../services/profileService';
import { Skill, getSkills } from '../../services/skillService';
import { EducationLevel } from '../../lib/education';
import { MATCHING_ENABLED, VIDEO_INTERVIEWS_ENABLED } from '../../config/features';
import { CandidateVideoInvites } from './videoInterview/CandidateVideoInvites';
import { statusLabel } from '../../lib/statusLabel';

// Gated by MATCHING_ENABLED (client decision 2026-10-15) — lazy so the
// SkillPicker/Skills-taxonomy code never ships to a candidate's session
// while the feature is parked. Not dead code; see src/config/features.ts.
const CapabilityProfileSection = MATCHING_ENABLED
  ? lazy(() =>
      import('../../components/candidate/CapabilityProfileSection').then((m) => ({
        default: m.CapabilityProfileSection,
      }))
    )
  : null;

interface CandidateDashboardProps {
  onLogout: () => void;
  onHomeClick: () => void;
  onJobListingsClick: () => void;
  onAboutClick: () => void;
  onLoginClick: () => void;
  onContactClick: () => void;
  onTermsClick?: () => void;
  userProfile?: { name: string; role: string };
}

export function CandidateDashboard({
  onLogout,
  onHomeClick,
  onJobListingsClick,
  onAboutClick,
  onLoginClick,
  onContactClick,
  onTermsClick,
  userProfile
}: CandidateDashboardProps) {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<'applications' | 'profile'>('applications');
  const [myApplications, setMyApplications] = useState<Application[]>([]);
  const [myOffers, setMyOffers] = useState<Offer[]>([]);
  const [myInterviews, setMyInterviews] = useState<CandidateInterviewView[]>([]);
  // SL-6 (I6.3): per application, absent = still checking, null = pending
  // (no record yet), a record = submitted. A failed read goes in
  // bioDataErrorByAppId instead, so it never shows as "pending".
  const [bioDataByAppId, setBioDataByAppId] = useState<Record<string, BioData | null>>({});
  const [bioDataErrorByAppId, setBioDataErrorByAppId] = useState<Record<string, string>>({});
  const [bioDataForm, setBioDataForm] = useState<Record<string, { nationalId: string; postalAddress: string }>>({});
  const [editingBioDataId, setEditingBioDataId] = useState<string | null>(null);
  const [savingBioDataId, setSavingBioDataId] = useState<string | null>(null);

  const NEEDS_BIODATA_STATUSES = ['shortlisted', 'interview', 'offer', 'hired'];

  const loadApplications = () => {
    if (user) {
      getApplicationsByCandidate(user.id).then(async (apps) => {
        setMyApplications(apps);
        const relevant = apps.filter((a) => NEEDS_BIODATA_STATUSES.includes(a.status));
        // Promise.all rejects the whole batch if even one record fails,
        // which made every application show "bio-data not submitted" —
        // including ones that had actually succeeded — whenever a single
        // pending record errored. allSettled keeps the successes and
        // reports only the ones that actually failed.
        const results = await Promise.allSettled(
          relevant.map(async (a) => [a.id, await getBioData(a.id)] as const)
        );
        const entries: (readonly [string, BioData | null])[] = [];
        const errors: Record<string, string> = {};
        let failures = 0;
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') entries.push(r.value);
          else {
            failures += 1;
            console.error(`Bio-data status read failed for ${relevant[i].id}`, r.reason);
            errors[relevant[i].id] = r.reason instanceof Error ? r.reason.message : String(r.reason);
          }
        });
        setBioDataByAppId(Object.fromEntries(entries));
        setBioDataErrorByAppId(errors);
        if (failures > 0) {
          toast.error(
            `Could not load bio-data status for ${failures} application${failures > 1 ? 's' : ''}. Reload to try again.`
          );
        }
      }).catch(() => {
        toast.error('Failed to load your applications. Please reload the page.');
      });
      getOffersForCandidate(user.id).then(setMyOffers).catch(() => {});
      getUpcomingInterviewsForCandidate(user.id).then(setMyInterviews).catch(() => {
        toast.error('Could not load your interview schedule. Reload to try again.');
      });
    }
  };

  useEffect(loadApplications, [user]);

  const handleOfferResponse = async (offer: Offer, decision: 'accepted' | 'rejected') => {
    if (!user) return;
    const verb = decision === 'accepted' ? 'accept' : 'decline';
    if (!(await confirm({
      title: `Are you sure you want to ${verb} the offer for ${offer.jobTitle}?`,
      variant: decision === 'accepted' ? 'default' : 'destructive',
    }))) return;
    try {
      await respondToOffer(offer, decision, user);
      loadApplications();
      toast.success(decision === 'accepted'
        ? 'Congratulations! Your acceptance has been recorded — the team will be in touch about next steps.'
        : 'Your response has been recorded. Thank you for letting us know.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to record your response.');
    }
  };

  const pendingOffers = myOffers.filter((o) => o.status === 'sent');

  // I2.5 (C19): confirm or decline an interview. Decline takes an optional
  // reason; cancelling the reason prompt cancels the decline.
  const [respondingInterviewId, setRespondingInterviewId] = useState<string | null>(null);
  const handleInterviewResponse = async (interview: CandidateInterviewView, response: 'confirmed' | 'declined') => {
    if (!user) return;
    let reason: string | undefined;
    if (response === 'declined') {
      const entered = await promptText({
        title: `Decline the interview for ${interview.jobTitle}?`,
        description: 'Optionally tell the team why, or suggest another time.',
        placeholder: 'Reason (optional)',
        confirmText: 'Decline interview',
        multiline: true,
      });
      if (entered === null) return;
      reason = entered;
    }
    setRespondingInterviewId(interview.id);
    try {
      await respondToInterview(interview.id, response, user, reason);
      const fresh = await getUpcomingInterviewsForCandidate(user.id);
      setMyInterviews(fresh);
      toast.success(
        response === 'confirmed'
          ? 'Thank you. Your attendance is confirmed.'
          : 'Your response has been recorded. The team has been told.'
      );
    } catch (err: unknown) {
      console.error('Failed to record interview response', err);
      // Most likely the interview changed meanwhile (cancelled, completed or
      // rescheduled by the team): reload the cards so the buttons match.
      toast.error('Your response could not be recorded. The interview may have changed; the latest details are shown now.');
      getUpcomingInterviewsForCandidate(user.id)
        .then(setMyInterviews)
        .catch(() => toast.error('Could not reload your interview schedule. Reload the page to try again.'));
    } finally {
      setRespondingInterviewId(null);
    }
  };

  /** SL-6: re-read one application's bio-data status after a failed read. */
  const retryBioData = async (applicationId: string) => {
    setBioDataErrorByAppId((prev) => {
      const next = { ...prev };
      delete next[applicationId];
      return next;
    });
    try {
      const record = await getBioData(applicationId);
      setBioDataByAppId((prev) => ({ ...prev, [applicationId]: record }));
    } catch (err: unknown) {
      console.error(`Bio-data status read failed for ${applicationId}`, err);
      setBioDataErrorByAppId((prev) => ({ ...prev, [applicationId]: err instanceof Error ? err.message : String(err) }));
    }
  };

  const handleSubmitBioData = async (applicationId: string) => {
    if (!user) return;
    const form = bioDataForm[applicationId];
    if (!form?.nationalId?.trim() || !form?.postalAddress?.trim()) {
      toast.error('Please fill in both fields.');
      return;
    }
    setSavingBioDataId(applicationId);
    try {
      await submitBioData(applicationId, user.id, form);
      setBioDataByAppId((prev) => ({
        ...prev,
        [applicationId]: { applicationId, candidateId: user.id, ...form },
      }));
      setEditingBioDataId(null);
      toast.success('Bio-data submitted.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to submit bio-data.');
    } finally {
      setSavingBioDataId(null);
    }
  };

  const nameParts = (user?.name || '').split(' ');
  const [profile, setProfile] = useState({
    firstName: nameParts[0] || '',
    lastName: nameParts.slice(1).join(' ') || '',
    email: user?.email || '',
    phone: '',
    gender: '',
    nationality: '',
    city: '',
    country: '',
  });
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [savedCv, setSavedCv] = useState<{ url?: string; name?: string }>({});
  // Candidate-matching spec §2.2 capability profile. yearsOfExperience is
  // kept as a string while editing (native number input), parsed on save —
  // stored as a number, never a band, so step 4's gradient keeps precision.
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [yearsOfExperience, setYearsOfExperience] = useState('');
  const [highestEducation, setHighestEducation] = useState<EducationLevel | ''>('');
  const [allSkills, setAllSkills] = useState<Skill[]>([]);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingCv, setUploadingCv] = useState(false);
  // A form that cannot distinguish "empty profile" from "failed to load"
  // must not be savable — a failed load used to leave the form blank, and
  // saving it then overwrote the candidate's real stored profile with
  // empty strings. 'loading'/'error' both block the form and the Save
  // button; only 'ready' means the fields reflect what is actually stored.
  const [profileLoadState, setProfileLoadState] = useState<'loading' | 'ready' | 'error'>('loading');

  const loadProfile = () => {
    if (!user) return;
    setProfileLoadState('loading');
    getCandidateProfile(user.id)
      .then((p: CandidateProfile) => {
        const parts = (p.name || user.name || '').split(' ');
        setProfile((prev) => ({
          ...prev,
          firstName: parts[0] || prev.firstName,
          lastName: parts.slice(1).join(' ') || prev.lastName,
          email: user.email,
          phone: p.phone || '',
          gender: p.gender || '',
          nationality: p.nationality || '',
          city: p.city || '',
          country: p.country || '',
        }));
        setDateOfBirth(p.dateOfBirth || '');
        setSavedCv({ url: p.cvUrl, name: p.cvFileName });
        setSkillIds(p.skillIds ?? []);
        setYearsOfExperience(p.yearsOfExperience != null ? String(p.yearsOfExperience) : '');
        setHighestEducation(p.highestEducation ?? '');
        setProfileLoadState('ready');
      })
      .catch((err) => {
        console.warn('Failed to load candidate profile', err);
        setProfileLoadState('error');
      });
  };

  // Load the persisted profile from Firestore.
  useEffect(loadProfile, [user]);

  // The Skills taxonomy, loaded once (spec §7: a few hundred small docs,
  // read once and cacheable). Includes inactive skills so a selection made
  // before a deactivation still resolves to a name — see SkillPicker.
  useEffect(() => {
    if (!MATCHING_ENABLED) return;
    getSkills(true)
      .then(setAllSkills)
      .catch((err) => console.error('Failed to load skills taxonomy', err));
  }, []);

  const handleSaveProfile = async () => {
    if (!user || profileLoadState !== 'ready') return;
    setSavingProfile(true);
    try {
      const years = Number(yearsOfExperience);
      await updateCandidateProfile(user.id, {
        name: `${profile.firstName} ${profile.lastName}`.trim(),
        phone: profile.phone,
        dateOfBirth,
        gender: profile.gender,
        nationality: profile.nationality,
        city: profile.city,
        country: profile.country,
        // Always sent (even empty) so removing every skill actually clears
        // it rather than being silently ignored on save. yearsOfExperience
        // and highestEducation use deleteField() for the same reason when
        // blank: omitting the key means "leave alone" to updateDoc, not
        // "clear it", so a candidate clearing either field would see it
        // reappear on reload. Do NOT change these back to a conditional
        // spread (`...(x ? {x} : {})`) — that's the right shape for a
        // create/backfill (see H4's backfillProfileFromApplication), where
        // "absent" correctly means "don't touch it", but wrong here, where
        // the user is editing an existing document and an empty field is a
        // deliberate clear.
        skillIds,
        yearsOfExperience: yearsOfExperience.trim() !== '' && !Number.isNaN(years) ? years : deleteField(),
        highestEducation: highestEducation ? highestEducation : deleteField(),
      });
      toast.success('Profile saved.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!user || !file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') || (file.type && file.type !== 'application/pdf')) {
      toast.error('Only PDF files are accepted for your CV.');
      e.target.value = '';
      return;
    }
    setUploadingCv(true);
    try {
      const up = await uploadProfileCv(user.id, file);
      setSavedCv({ url: up.url, name: up.name });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to upload CV.');
    } finally {
      setUploadingCv(false);
    }
  };

  const timelineSteps = (currentStage: string) => {
    const stages = ['applied', 'longlisted', 'shortlisted', 'interview', 'offer', 'hired'];
    const currentIndex = stages.indexOf(currentStage);

    return [
      { label: statusLabel('applied'), status: 'completed' as const },
      { label: 'Longlisted', status: (currentIndex >= 2 ? ('completed' as const) : currentIndex === 1 ? ('current' as const) : ('upcoming' as const)) },
      { label: 'Shortlisted', status: (currentIndex >= 3 ? ('completed' as const) : currentIndex === 2 ? ('current' as const) : ('upcoming' as const)) },
      { label: 'Interview', status: (currentIndex >= 4 ? ('completed' as const) : currentIndex === 3 ? ('current' as const) : ('upcoming' as const)) },
      { label: 'Offer', status: (currentIndex >= 5 ? ('completed' as const) : currentIndex === 4 ? ('current' as const) : ('upcoming' as const)) },
    ];
  };

  const isLoggedIn = !!userProfile;

  return (
    <div className="min-h-screen bg-background font-sans overflow-x-hidden relative flex flex-col">
      {/* Header */}
      <CandidateHeader
        onLoginClick={onLoginClick}
        onAboutClick={onAboutClick}
        onHomeClick={onHomeClick}
        onJobListingsClick={onJobListingsClick}
        activePage="dashboard"
        isLoggedIn={isLoggedIn}
        userProfile={{ name: userProfile?.name || '' }}
        onLogout={onLogout}
      />

      {/* Dashboard Content */}
      {isLoggedIn && (
        <div className="max-w-7xl mx-auto px-6 py-12 w-full flex-1">
          <div className="mb-8 flex items-start justify-between">
            <div>
              <h1 className="text-3xl font-bold text-autumn-charcoal mb-2">Welcome back, {profile.firstName}!</h1>
              <p className="text-gray-600">Here is what is happening with your job applications.</p>
            </div>
            <div className="flex items-center gap-3">
              <Button
                variant="outline"
                className="gap-2 text-autumn-orange border-autumn-orange hover:bg-autumn-orange hover:text-white"
                onClick={onJobListingsClick}
              >
                <Briefcase className="size-4" />
                Open Vacancies
              </Button>
              <NotificationBell />
            </div>
          </div>

          {/* Pending offers — candidate accept/decline */}
          {pendingOffers.length > 0 && (
            <div className="mb-8 space-y-4">
              {pendingOffers.map((offer) => (
                <div key={offer.id} className="bg-green-50 border border-green-200 rounded-xl p-6">
                  <h3 className="text-lg font-bold text-green-900 mb-1">
                    You have an offer for {offer.jobTitle}!
                  </h3>
                  <p className="text-sm text-green-800 mb-4">
                    {offer.salary ? `Compensation: ${offer.currency ?? ''} ${offer.salary}. ` : ''}
                    {offer.startDate ? `Proposed start date: ${offer.startDate}. ` : ''}
                    {offer.notes ? offer.notes : ''}
                  </p>
                  <div className="flex gap-3">
                    <Button className="bg-green-600 hover:bg-green-700 text-white" onClick={() => handleOfferResponse(offer, 'accepted')}>
                      Accept Offer
                    </Button>
                    <Button variant="outline" className="text-red-600 border-red-200 hover:bg-red-50" onClick={() => handleOfferResponse(offer, 'rejected')}>
                      Decline
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* VI5.4: open video interviews (deadline, status, resend my link) and submitted ones. */}
          {VIDEO_INTERVIEWS_ENABLED && user && <CandidateVideoInvites candidateId={user.id} />}

          {/* G5: upcoming interviews — date, time, mode, location/link,
              duration, candidate instructions. No panel names, scores,
              comments or interview questions appear anywhere in this
              block or anywhere this data flows from — getUpcomingInterviewsForCandidate
              never fetches that data in the first place (see
              interviewService.ts), it isn't a filter applied here. With
              the invitation email deferred, this card is the only way a
              candidate learns they have an interview. */}
          {myInterviews.length > 0 && (
            <div className="mb-8 space-y-4">
              {myInterviews.map((interview) => {
                const scheduled = new Date(interview.scheduledAt);
                const ModeIcon = interview.mode === 'video' ? Video : interview.mode === 'phone' ? Phone : MapPin;
                const modeLabel = { 'in-person': 'In person', video: 'Video call', phone: 'Phone call', 'async-video': 'Video interview (recorded)' }[interview.mode];
                return (
                  <div key={interview.id} className="bg-purple-50 border border-purple-200 rounded-xl p-6">
                    <h3 className="text-lg font-bold text-purple-900 mb-3">
                      Interview scheduled — {interview.jobTitle}
                    </h3>
                    <div className="flex flex-wrap gap-5 text-sm text-purple-900 mb-2">
                      <span className="flex items-center gap-1.5">
                        <Calendar className="size-4" />
                        {scheduled.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <Clock className="size-4" />
                        {scheduled.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ({interview.durationMinutes} mins)
                      </span>
                      <span className="flex items-center gap-1.5">
                        <ModeIcon className="size-4" />
                        {modeLabel}
                      </span>
                    </div>
                    {interview.locationOrLink && (
                      <p className="text-sm text-purple-800 mb-1">
                        <strong>{interview.mode === 'in-person' ? 'Location' : 'Link'}:</strong> {interview.locationOrLink}
                      </p>
                    )}
                    {interview.candidateInstructions && (
                      <p className="text-sm text-purple-800 mt-2 whitespace-pre-wrap">{interview.candidateInstructions}</p>
                    )}
                    <div className="mt-4 pt-4 border-t border-purple-200 flex flex-wrap items-center gap-3">
                      {interview.candidateResponse === 'confirmed' && (
                        <p className="text-sm font-medium text-autumn-green">You have confirmed this interview.</p>
                      )}
                      {interview.candidateResponse === 'declined' && (
                        <p className="text-sm font-medium text-autumn-red">
                          You have declined this interview.{interview.declineReason ? ` Reason: ${interview.declineReason}` : ''}
                        </p>
                      )}
                      {interview.candidateResponse === 'pending' && (
                        <p className="text-sm text-purple-900">Please let us know if you can attend.</p>
                      )}
                      <div className="flex gap-2 ml-auto">
                        {interview.candidateResponse !== 'confirmed' && (
                          <Button
                            size="sm"
                            className="bg-autumn-green hover:bg-autumn-green/90 text-white"
                            disabled={respondingInterviewId === interview.id}
                            onClick={() => handleInterviewResponse(interview, 'confirmed')}
                          >
                            {interview.candidateResponse === 'declined' ? 'Confirm instead' : 'Confirm'}
                          </Button>
                        )}
                        {interview.candidateResponse !== 'declined' && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-autumn-red border-autumn-red/30 hover:bg-autumn-red/10 hover:text-autumn-red"
                            disabled={respondingInterviewId === interview.id}
                            onClick={() => handleInterviewResponse(interview, 'declined')}
                          >
                            {interview.candidateResponse === 'confirmed' ? "Can't attend" : 'Decline'}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Stats Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-12">
            <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-medium text-gray-500">Total Applications</h3>
                <div className="p-2 bg-blue-50 text-blue-600 rounded-lg">
                  <FileText className="size-5" />
                </div>
              </div>
              <p className="text-3xl font-bold text-autumn-charcoal">{myApplications.length}</p>
              <p className="text-sm text-gray-500 mt-2">All time</p>
            </div>

            <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-medium text-gray-500">Interviews</h3>
                <div className="p-2 bg-purple-50 text-purple-600 rounded-lg">
                  <User className="size-5" />
                </div>
              </div>
              <p className="text-3xl font-bold text-autumn-charcoal">{myApplications.filter((a) => a.status === 'interview').length}</p>
              <p className="text-sm text-gray-500 mt-2">In interview stage</p>
            </div>

            <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-medium text-gray-500">Offers</h3>
                <div className="p-2 bg-orange-50 text-autumn-orange rounded-lg">
                  <Search className="size-5" />
                </div>
              </div>
              <p className="text-3xl font-bold text-autumn-charcoal">{myApplications.filter((a) => a.status === 'offer' || a.status === 'hired').length}</p>
              <p className="text-sm text-gray-500 mt-2">Offers & hires</p>
            </div>
          </div>

          <div className="bg-card rounded-2xl border border-border shadow-sm overflow-hidden">
            <div className="border-b border-border">
              <div className="flex items-center gap-8 px-8">
                <button
                  className={`py-4 text-sm font-medium border-b-2 transition-colors ${activeTab === 'applications'
                    ? 'border-autumn-orange text-autumn-orange'
                    : 'border-transparent text-gray-500 hover:text-gray-700'
                    }`}
                  onClick={() => setActiveTab('applications')}
                >
                  My Applications
                </button>
                <button
                  className={`py-4 text-sm font-medium border-b-2 transition-colors ${activeTab === 'profile'
                    ? 'border-autumn-orange text-autumn-orange'
                    : 'border-transparent text-gray-500 hover:text-gray-700'
                    }`}
                  onClick={() => setActiveTab('profile')}
                >
                  My Profile
                </button>
              </div>
            </div>

            <div className="p-8">
              {activeTab === 'applications' ? (
                <div className="space-y-6">
                  {myApplications.length === 0 && (
                    <div className="text-center py-12 text-gray-500">
                      <FileText className="size-10 mx-auto mb-3 text-gray-300" />
                      <p className="font-medium text-gray-900 mb-1">No applications yet</p>
                      <p className="text-sm mb-4">Browse the open vacancies and apply to get started.</p>
                      <Button
                        variant="outline"
                        className="text-autumn-orange border-autumn-orange hover:bg-autumn-orange hover:text-white"
                        onClick={onJobListingsClick}
                      >
                        View Open Vacancies
                      </Button>
                    </div>
                  )}
                  {myApplications.map((app) => (
                    <div key={app.id} className="border border-border rounded-xl p-6 hover:shadow-md transition-shadow bg-white">
                      <div className="flex items-start justify-between mb-6">
                        <div>
                          <h3 className="text-xl font-bold text-autumn-charcoal mb-1">{app.jobTitle}</h3>
                          <p className="text-gray-500 text-sm mb-3">
                            {app.department} • Applied on{' '}
                            {app.appliedAt?.toDate ? app.appliedAt.toDate().toLocaleDateString() : '—'}
                          </p>
                          <StatusBadge status={app.status} />
                        </div>
                      </div>

                      {['regretted', 'rejected', 'withdrawn'].includes(app.status) ? (
                        <p className="text-sm text-gray-500">
                          This application is no longer in progress. Thank you for your interest — we encourage you to apply for future roles.
                        </p>
                      ) : (
                        <StatusTimeline steps={timelineSteps(app.status)} />
                      )}

                      {NEEDS_BIODATA_STATUSES.includes(app.status) && (
                        <div className="mt-6 pt-6 border-t border-border">
                          {bioDataByAppId[app.id] ? (
                            <p className="text-sm text-green-700 flex items-center gap-1.5">
                              <FileText className="size-4" /> Bio-data submitted.
                            </p>
                          ) : bioDataErrorByAppId[app.id] ? (
                            <div role="alert" className="flex items-center justify-between gap-3 bg-muted border border-border rounded-lg p-4">
                              <p className="text-sm text-autumn-red">
                                We could not check whether your bio-data was submitted: {bioDataErrorByAppId[app.id]}
                              </p>
                              <Button size="sm" variant="outline" onClick={() => retryBioData(app.id)}>
                                Try again
                              </Button>
                            </div>
                          ) : !(app.id in bioDataByAppId) ? (
                            <p className="text-sm text-muted-foreground">Checking your bio-data status…</p>
                          ) : editingBioDataId === app.id ? (
                            <div className="space-y-3 bg-orange-50/50 border border-orange-100 rounded-lg p-4">
                              <p className="text-sm font-medium text-autumn-charcoal">Complete your bio-data</p>
                              <div className="grid grid-cols-2 gap-3">
                                <input
                                  type="text"
                                  placeholder="National ID / Passport No. *"
                                  value={bioDataForm[app.id]?.nationalId || ''}
                                  onChange={(e) =>
                                    setBioDataForm((prev) => ({
                                      ...prev,
                                      [app.id]: { ...prev[app.id], nationalId: e.target.value, postalAddress: prev[app.id]?.postalAddress || '' },
                                    }))
                                  }
                                  className="w-full p-2 border border-border rounded-lg text-sm"
                                />
                                <input
                                  type="text"
                                  placeholder="Postal/Physical Address *"
                                  value={bioDataForm[app.id]?.postalAddress || ''}
                                  onChange={(e) =>
                                    setBioDataForm((prev) => ({
                                      ...prev,
                                      [app.id]: { ...prev[app.id], postalAddress: e.target.value, nationalId: prev[app.id]?.nationalId || '' },
                                    }))
                                  }
                                  className="w-full p-2 border border-border rounded-lg text-sm"
                                />
                              </div>
                              <div className="flex gap-2">
                                <Button
                                  size="sm"
                                  disabled={savingBioDataId === app.id}
                                  onClick={() => handleSubmitBioData(app.id)}
                                >
                                  {savingBioDataId === app.id ? 'Submitting…' : 'Submit'}
                                </Button>
                                <Button size="sm" variant="outline" onClick={() => setEditingBioDataId(null)}>
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between bg-orange-50/50 border border-orange-100 rounded-lg p-4">
                              <p className="text-sm text-autumn-charcoal">You've been shortlisted — please complete your bio-data.</p>
                              <Button size="sm" onClick={() => setEditingBioDataId(app.id)}>
                                Complete Bio-Data
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : profileLoadState === 'loading' ? (
                <div className="py-16 text-center text-gray-500">Loading your profile…</div>
              ) : profileLoadState === 'error' ? (
                <div className="py-16 text-center">
                  <p className="text-red-600 font-medium mb-3">
                    We couldn't load your profile. Saving is disabled until it loads, so your
                    existing details aren't overwritten with blanks.
                  </p>
                  <Button variant="outline" onClick={loadProfile}>Retry</Button>
                </div>
              ) : (
                <div className="space-y-8">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <div>
                      <h3 className="text-lg font-bold text-autumn-charcoal mb-4">Personal Information</h3>
                      <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="text-sm text-gray-500 block mb-1">First Name</label>
                            <input
                              type="text"
                              value={profile.firstName}
                              onChange={(e) => setProfile({ ...profile, firstName: e.target.value })}
                              className="w-full p-2 border border-border rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="text-sm text-gray-500 block mb-1">Last Name</label>
                            <input
                              type="text"
                              value={profile.lastName}
                              onChange={(e) => setProfile({ ...profile, lastName: e.target.value })}
                              className="w-full p-2 border border-border rounded-lg"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="text-sm text-gray-500 block mb-1">Email</label>
                          <input
                            type="email"
                            value={profile.email}
                            className="w-full p-2 border border-border rounded-lg bg-gray-50"
                            disabled
                          />
                        </div>
                        <div className="grid grid-cols-3 gap-4">
                          <div>
                            <label className="text-sm text-gray-500 block mb-1">Phone</label>
                            <input
                              type="tel"
                              value={profile.phone}
                              onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                              className="w-full p-2 border border-border rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="text-sm text-gray-500 block mb-1">Date of Birth</label>
                            <input
                              type="date"
                              value={dateOfBirth}
                              onChange={(e) => setDateOfBirth(e.target.value)}
                              className="w-full p-2 border border-border rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="text-sm text-gray-500 block mb-1">Gender</label>
                            <select
                              value={profile.gender}
                              onChange={(e) => setProfile({ ...profile, gender: e.target.value })}
                              className="w-full p-2 border border-border rounded-lg bg-white"
                            >
                              <option value="">Select…</option>
                              <option value="female">Female</option>
                              <option value="male">Male</option>
                              <option value="other">Other</option>
                              <option value="prefer-not-to-say">Prefer not to say</option>
                            </select>
                          </div>
                        </div>
                        <div className="grid grid-cols-3 gap-4">
                          <div>
                            <label className="text-sm text-gray-500 block mb-1">Nationality</label>
                            <input
                              type="text"
                              value={profile.nationality}
                              onChange={(e) => setProfile({ ...profile, nationality: e.target.value })}
                              className="w-full p-2 border border-border rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="text-sm text-gray-500 block mb-1">City</label>
                            <input
                              type="text"
                              value={profile.city}
                              onChange={(e) => setProfile({ ...profile, city: e.target.value })}
                              className="w-full p-2 border border-border rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="text-sm text-gray-500 block mb-1">Country</label>
                            <input
                              type="text"
                              value={profile.country}
                              onChange={(e) => setProfile({ ...profile, country: e.target.value })}
                              className="w-full p-2 border border-border rounded-lg"
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div>
                      <h3 className="text-lg font-bold text-autumn-charcoal mb-4">My CV</h3>
                      <p className="text-sm text-gray-500 mb-4">
                        Upload a CV once and reuse it when applying for jobs.
                      </p>
                      {savedCv.url ? (
                        <div className="flex items-center justify-between bg-green-50 border border-green-200 rounded-lg p-4 mb-4">
                          <div className="flex items-center gap-2 text-sm text-green-800">
                            <FileText className="size-4" />
                            <span className="font-medium">{savedCv.name}</span>
                          </div>
                          <a href={savedCv.url} target="_blank" rel="noreferrer" className="text-sm text-blue-600 hover:underline">
                            View
                          </a>
                        </div>
                      ) : (
                        <p className="text-sm text-gray-400 italic mb-4">No CV saved yet.</p>
                      )}
                      <div className="relative inline-block">
                        <Button variant="outline" className="pointer-events-none" disabled={uploadingCv}>
                          {uploadingCv ? 'Uploading…' : savedCv.url ? 'Replace CV' : 'Upload CV'}
                        </Button>
                        <input
                          type="file"
                          accept=".pdf"
                          className="absolute inset-0 opacity-0 cursor-pointer"
                          onChange={handleCvUpload}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Gated by MATCHING_ENABLED — asking for capability data
                      nothing reads is worse than not asking. Must not
                      render at all, not just be visually hidden. */}
                  {MATCHING_ENABLED && CapabilityProfileSection && (
                    <Suspense fallback={null}>
                      <CapabilityProfileSection
                        allSkills={allSkills}
                        skillIds={skillIds}
                        setSkillIds={setSkillIds}
                        yearsOfExperience={yearsOfExperience}
                        setYearsOfExperience={setYearsOfExperience}
                        highestEducation={highestEducation}
                        setHighestEducation={setHighestEducation}
                      />
                    </Suspense>
                  )}

                  <div className="flex justify-end pt-6 border-t border-border sticky bottom-0 bg-card">
                    <Button
                      className="bg-autumn-primary hover:bg-autumn-dark text-white px-8"
                      disabled={savingProfile}
                      onClick={handleSaveProfile}
                    >
                      {savingProfile ? 'Saving…' : 'Save Changes'}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Minimal footer */}
      <footer className="bg-[#1a1a1a] text-white text-center py-6 mt-auto">
        <div className="container mx-auto px-6 text-sm text-gray-400">
          <button
            onClick={onTermsClick}
            className="bg-transparent border-none cursor-pointer text-gray-400 hover:text-white mr-4 transition-colors"
          >
            Terms and Conditions
          </button>
          <button
            onClick={onContactClick}
            className="bg-transparent border-none cursor-pointer text-gray-400 hover:text-white transition-colors"
          >
            Contact Us
          </button>
        </div>
      </footer>
    </div>
  );
}
