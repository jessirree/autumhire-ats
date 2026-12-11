import React from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useNavigate,
  useParams,
  useLocation,
  Outlet,
} from "react-router-dom";
import "./index.css";

import { toast } from "sonner";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { Toaster } from "./components/ui/sonner";
import { DialogHost } from "./components/ui/confirm-dialog";
import { AlertCircle } from "lucide-react";
import { Button } from "./components/ui/button";
import { Job as JobType, getJobById, isJobOpen } from "./services/jobService";
import { ProtectedRoute } from "./components/auth/ProtectedRoute";
import { DashboardLayout } from "./layouts/DashboardLayout";
import { LoginPage } from "./pages/auth/LoginPage";
import { SignupPage } from "./pages/auth/SignupPage";

// Candidate pages
import { JobBoard } from "./pages/candidate/JobBoard";
import { JobDetail } from "./pages/candidate/JobDetail";
import { ApplicationForm } from "./pages/candidate/ApplicationForm";
import { CandidateDashboard } from "./pages/candidate/CandidateDashboard";
import { AboutUs } from "./pages/candidate/AboutUs";
import { ContactUs } from "./pages/candidate/ContactUs";
import { TermsandConditions } from "./pages/candidate/TermsandConditions";

// Recruiter pages
import { RecruiterDashboard } from "./pages/recruiter/RecruiterDashboard";
import { ApplicationsPage } from "./pages/recruiter/ApplicationsPage";
import { CandidateDetail } from "./pages/recruiter/CandidateDetail";
import { JobRequisitionsPage } from "./pages/recruiter/JobRequisitionsPage";
import { NewRequisitionPage } from "./pages/recruiter/NewRequisitionPage";
import { JobAdvertsPage } from "./pages/recruiter/JobAdvertsPage";
import { ScreeningPage } from "./pages/recruiter/ScreeningPage";
import { CandidatesPage } from "./pages/recruiter/CandidatesPage";
import { InterviewsPage as RecruiterInterviewsPage } from "./pages/recruiter/InterviewsPage";
import { OffersPage } from "./pages/recruiter/OffersPage";
import { JobViewPage } from "./pages/recruiter/JobViewPage";

// Hiring Manager pages
import { HiringManagerDashboard } from "./pages/hiring-manager/HiringManagerDashboard";
import { ShortlistingPage } from "./pages/hiring-manager/ShortlistingPage";
import { CandidateDetail as HMCandidateDetail } from "./pages/hiring-manager/CandidateDetail";
import { OfferApprovalPage } from "./pages/hiring-manager/OfferApprovalPage";
import { InterviewsPage } from "./pages/hiring-manager/InterviewsPage";
import { RequisitionApprovals } from "./pages/hiring-manager/RequisitionApprovals";
import { HiringJobsPage } from "./pages/hiring-manager/HiringJobsPage";

// Admin pages
import { AdminDashboard } from "./pages/admin/AdminDashboard";
import { CreateJob } from "./pages/admin/CreateJob";
import { UserManagement } from "./pages/admin/UserManagement";
import { PositionsPage } from "./pages/admin/PositionsPage";
import { TemplateManagement } from "./pages/admin/TemplateManagement";
import { PrescreeningBuilder } from "./pages/admin/PrescreeningBuilder";
import { MATCHING_ENABLED, VIDEO_INTERVIEWS_ENABLED } from "./config/features";

// Row 5.6 skills bank. Gated by MATCHING_ENABLED (client decision
// 2026-10-15) — lazy so SkillsPage's chunk never ships while the feature
// is parked. Not dead code; see src/config/features.ts.
const SkillsPage = MATCHING_ENABLED
  ? React.lazy(() => import("./pages/admin/SkillsPage").then((m) => ({ default: m.SkillsPage })))
  : null;
// Video interviews (Wave 5, 2026-12-11): real routes, lazy so the module's
// chunks load only on its pages. Gated by VIDEO_INTERVIEWS_ENABLED
// (src/config/features.ts). The candidate's /vi/:token sits outside
// AuthProvider, ProtectedRoute and DashboardLayout (see App below).
const ViCandidatePage = VIDEO_INTERVIEWS_ENABLED
  ? React.lazy(() => import("./pages/candidate/videoInterview/VideoInterviewPage").then((m) => ({ default: m.VideoInterviewPage })))
  : null;
const ViTracker = VIDEO_INTERVIEWS_ENABLED
  ? React.lazy(() => import("./pages/recruiter/videoInterview/VideoInterviewsPage").then((m) => ({ default: m.VideoInterviewsPage })))
  : null;
const ViReview = VIDEO_INTERVIEWS_ENABLED
  ? React.lazy(() => import("./pages/recruiter/videoInterview/VideoInterviewReview").then((m) => ({ default: m.VideoInterviewReview })))
  : null;
const ViCompare = VIDEO_INTERVIEWS_ENABLED
  ? React.lazy(() => import("./pages/recruiter/videoInterview/VideoCompare").then((m) => ({ default: m.VideoCompare })))
  : null;
const ViKitBuilder = VIDEO_INTERVIEWS_ENABLED
  ? React.lazy(() => import("./pages/admin/VideoKitBuilder").then((m) => ({ default: m.VideoKitBuilder })))
  : null;

/**
 * The staff video routes inside one role's DashboardLayout: tracker, compare,
 * review, and (admins and recruiters, M41) the kit builder. Each role keeps
 * its own URL segment, as DashboardLayout navigates to /{role}/{page}: the
 * builder is /admin/video-kits for admins and /recruiter/video-kits for
 * recruiters.
 */
function viStaffRoutes(withKits: boolean) {
  if (!ViTracker || !ViReview || !ViCompare || !ViKitBuilder) return null;
  const lazy = (el: React.ReactNode) => <React.Suspense fallback={null}>{el}</React.Suspense>;
  return [
    <Route key="vi-list" path="video-interviews" element={lazy(<ViTracker />)} />,
    <Route key="vi-compare" path="video-interviews/compare" element={lazy(<ViCompare />)} />,
    <Route key="vi-review" path="video-interviews/:id" element={lazy(<ViReview />)} />,
    ...(withKits ? [<Route key="vi-kits" path="video-kits" element={lazy(<ViKitBuilder />)} />] : []),
  ];
}
import { ReportsPage } from "./pages/admin/ReportsPage";
import { WorkflowConfiguration } from "./pages/admin/WorkflowConfiguration";
import { SystemSettings } from "./pages/admin/SystemSettings";

// A wrapper to handle the complex mock properties previously passed to Candidate views
function CandidateViewsWrapper({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const { user, isAuthenticated, logout } = useAuth();

  const handleJobClick = (jobId: string) => navigate(`/jobs/${jobId}`);
  const handleLoginClick = () => navigate("/login");
  const handleHomeClick = () => {
    if (isAuthenticated && user?.role === "candidate")
      navigate("/candidate/dashboard");
    else navigate("/");
  };
  const handleAboutClick = () => navigate("/about");
  const handleJobListingsClick = () => navigate("/jobs");
  const handleContactClick = () => navigate("/contact");
  const handleTermsClick = () => navigate("/terms");

  const handleLogout = async () => {
    await logout();
    navigate("/");
  };

  return React.cloneElement(children as React.ReactElement, {
    onJobClick: handleJobClick,
    onLoginClick: handleLoginClick,
    onHomeClick: handleHomeClick,
    onAboutClick: handleAboutClick,
    onJobListingsClick: handleJobListingsClick,
    onContactClick: handleContactClick,
    onTermsClick: handleTermsClick,
    onLogout: handleLogout,
    isLoggedIn: isAuthenticated,
    userProfile:
      isAuthenticated && user?.role === "candidate"
        ? { name: user.name, role: "Candidate" }
        : undefined,
  });
}

function JobDetailWrapper() {
  const navigate = useNavigate();
  const { jobId } = useParams();
  return (
    <JobDetail
      jobId={jobId || ""}
      onBack={() => navigate("/jobs")}
      onApply={() => navigate(`/jobs/${jobId}/apply`)}
    />
  );
}

function ApplicationFormWrapper() {
  const navigate = useNavigate();
  const { jobId } = useParams();
  const [job, setJob] = React.useState<JobType | null>(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    if (!jobId) {
      setLoading(false);
      return;
    }
    getJobById(jobId)
      .then(setJob)
      .catch(() => setJob(null))
      .finally(() => setLoading(false));
  }, [jobId]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 text-gray-500">
        Loading…
      </div>
    );
  }
  // G3: opening /jobs/:id/apply directly on a closed (or missing) job used
  // to redirect to /jobs with no explanation. Show the same "no longer
  // available" state JobDetail.tsx already has instead of bouncing silently.
  if (!job || !isJobOpen(job)) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
        <div className="bg-white rounded-lg border border-gray-200 p-10 text-center max-w-md">
          <AlertCircle className="size-10 text-gray-400 mx-auto mb-4" />
          <h2 className="text-xl font-semibold mb-2">Job is no longer available</h2>
          <p className="text-gray-600 mb-6">
            {job
              ? "This position has closed and is not accepting applications."
              : "This position is closed or the link is no longer valid."}
          </p>
          <Button variant="outline" onClick={() => navigate("/jobs")}>Back to Jobs</Button>
        </div>
      </div>
    );
  }
  return (
    <ApplicationForm
      job={job}
      onBack={() => navigate(-1)}
      onSubmit={() => {
        toast.success(
          "Application submitted successfully! You will receive a confirmation notification.",
        );
        navigate("/jobs");
      }}
    />
  );
}

function RecruiterCandidateDetailWrapper({
  fallback = "/recruiter/applications",
}: {
  /** Where Back goes when the page was opened without a returnTo (e.g. a pasted URL). */
  fallback?: string;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams();
  // B: restores the Applications filters the recruiter had when they opened
  // this candidate, carried via route state (set where onViewCandidate is
  // passed below) rather than falling back to a bare, unfiltered list.
  const returnTo =
    (location.state as { returnTo?: string } | null)?.returnTo ?? fallback;
  return (
    <CandidateDetail
      candidateId={id || ""}
      onBack={() => navigate(returnTo)}
    />
  );
}

function HMCandidateDetailWrapper() {
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams();
  // C5: Back returns to the list the candidate's name was clicked on.
  const returnTo =
    (location.state as { returnTo?: string } | null)?.returnTo ?? "/hiring/shortlisting";
  return (
    <HMCandidateDetail
      candidateId={id || ""}
      onBack={() => navigate(returnTo)}
    />
  );
}

/** I4.1 (C6, LL-3): the read-only job page, one component for every staff role. */
function JobViewWrapper() {
  const { id } = useParams();
  return <JobViewPage jobId={id || ""} />;
}

function RecruiterPostJobWrapper() {
  const navigate = useNavigate();
  const searchParams = new URLSearchParams(window.location.search);
  const requisitionId = searchParams.get("req") || undefined;
  const editJobId = searchParams.get("edit") || undefined;
  return (
    <CreateJob
      editJobId={editJobId}
      fromRequisitionId={requisitionId}
      onBack={() =>
        navigate(
          editJobId
            ? "/recruiter/adverts"
            : requisitionId
              ? "/recruiter/requisitions"
              : "/recruiter/adverts",
        )
      }
      onSubmit={() => navigate("/recruiter/adverts")}
      onSkip={() => navigate("/recruiter/adverts")}
    />
  );
}

function EditJobWrapper() {
  const navigate = useNavigate();
  const { id } = useParams();
  return (
    <CreateJob
      editJobId={id}
      onBack={() => navigate("/admin/dashboard")}
      onSubmit={() => navigate("/admin/dashboard")}
      onSkip={() => navigate("/admin/dashboard")}
    />
  );
}

function UnderConstruction({ pageName }: { pageName: string }) {
  return (
    <div className="p-8">
      <div className="bg-white rounded-lg border border-gray-200 p-12 text-center">
        <h2 className="text-xl font-semibold mb-2">{pageName}</h2>
        <p className="text-gray-600">This feature is under construction</p>
      </div>
    </div>
  );
}

function RootRedirect() {
  const { user, isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-autumn-primary"></div>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" replace />;
  }

  const rolePath = user.role === "hiring-manager" ? "hiring" : user.role;
  return <Navigate to={`/${rolePath}/dashboard`} replace />;
}

function AppRoutes() {
  const navigate = useNavigate();

  return (
    <Routes>
      {/* Root Redirect */}
      <Route path="/" element={<RootRedirect />} />

      {/* Public Pages */}
      <Route
        path="/jobs"
        element={
          <CandidateViewsWrapper>
            <JobBoard {...({} as any)} />
          </CandidateViewsWrapper>
        }
      />
      <Route
        path="/about"
        element={
          <CandidateViewsWrapper>
            <AboutUs {...({} as any)} />
          </CandidateViewsWrapper>
        }
      />
      <Route
        path="/contact"
        element={
          <CandidateViewsWrapper>
            <ContactUs {...({} as any)} />
          </CandidateViewsWrapper>
        }
      />
      <Route
        path="/terms"
        element={
          <CandidateViewsWrapper>
            <TermsandConditions {...({} as any)} />
          </CandidateViewsWrapper>
        }
      />

      {/* Jobs Flow (Public) */}
      <Route path="/jobs/:jobId" element={<JobDetailWrapper />} />
      <Route path="/jobs/:jobId/apply" element={<ApplicationFormWrapper />} />

      {/* Auth Routes */}
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />

      {/* Candidate Protected Route */}
      <Route
        path="/candidate/*"
        element={
          <ProtectedRoute allowedRoles={["candidate"]}>
            <Outlet />
          </ProtectedRoute>
        }
      >
        <Route
          path="dashboard"
          element={
            <CandidateViewsWrapper>
              <CandidateDashboard {...({} as any)} />
            </CandidateViewsWrapper>
          }
        />
      </Route>

      {/* Admin */}
      <Route
        path="/admin"
        element={
          <ProtectedRoute allowedRoles={["admin"]}>
            <DashboardLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route
          path="dashboard"
          element={
            <AdminDashboard
              onNavigate={(path) => navigate(`/admin/${path}`)}
              initialTab="jobs"
            />
          }
        />
        <Route
          path="users"
          element={
            <div className="p-8">
              <UserManagement />
            </div>
          }
        />
        <Route path="positions" element={<PositionsPage />} />
        <Route
          path="requisition-approvals"
          element={<RequisitionApprovals />}
        />
        <Route path="templates" element={<TemplateManagement />} />
        <Route path="screening" element={<PrescreeningBuilder />} />
        {MATCHING_ENABLED && SkillsPage && (
          <Route
            path="skills"
            element={
              <React.Suspense fallback={null}>
                <SkillsPage />
              </React.Suspense>
            }
          />
        )}
        <Route path="workflow" element={<WorkflowConfiguration />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="settings" element={<SystemSettings />} />
        <Route
          path="post-job"
          element={
            <CreateJob
              onBack={() => navigate("/admin/dashboard")}
              onSubmit={() => navigate("/admin/dashboard")}
              onSkip={() => navigate("/admin/dashboard")}
            />
          }
        />
        <Route path="edit-job/:id" element={<EditJobWrapper />} />
        <Route path="jobs/:id" element={<JobViewWrapper />} />
        {/* C5 for admins (HF5): same page as the recruiter's. */}
        <Route
          path="candidate-detail/:id"
          element={<RecruiterCandidateDetailWrapper fallback="/admin/dashboard" />}
        />
        {viStaffRoutes(true)}
        <Route
          path="*"
          element={<UnderConstruction pageName="Admin Feature" />}
        />
      </Route>

      {/* Recruiter */}
      <Route
        path="/recruiter"
        element={
          <ProtectedRoute allowedRoles={["recruiter"]}>
            <DashboardLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<RecruiterDashboard />} />
        <Route
          path="requisitions"
          element={
            <JobRequisitionsPage
              onCreateRequisition={() =>
                navigate("/recruiter/requisitions/new")
              }
              onPublish={(id) => navigate(`/recruiter/post-job?req=${id}`)}
            />
          }
        />
        <Route
          path="requisitions/new"
          element={
            <NewRequisitionPage
              onBack={() => navigate("/recruiter/requisitions")}
              onSuccess={() => navigate("/recruiter/requisitions")}
            />
          }
        />
        <Route
          path="adverts"
          element={
            <JobAdvertsPage
              onCreateAdvert={() => navigate("/recruiter/post-job")}
              onEditAdvert={(jobId) =>
                navigate(`/recruiter/post-job?edit=${jobId}`)
              }
              onViewApplications={(jobId) =>
                navigate(`/recruiter/applications?job=${jobId}`)
              }
              onViewJob={(jobId) =>
                navigate(`/recruiter/jobs/${jobId}`, { state: { returnTo: "/recruiter/adverts" } })
              }
            />
          }
        />
        <Route
          path="applications"
          element={
            <ApplicationsPage
              onViewCandidate={(id, returnQuery) =>
                navigate(`/recruiter/candidate-detail/${id}`, {
                  state: {
                    returnTo: `/recruiter/applications${returnQuery ? `?${returnQuery}` : ""}`,
                  },
                })
              }
            />
          }
        />
        <Route path="screening" element={<ScreeningPage />} />
        <Route
          path="candidates"
          element={
            <CandidatesPage
              onViewCandidate={(id) =>
                navigate(`/recruiter/candidate-detail/${id}`)
              }
            />
          }
        />
        <Route path="interviews" element={<RecruiterInterviewsPage />} />
        <Route path="offers" element={<OffersPage />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route
          path="candidate-detail/:id"
          element={<RecruiterCandidateDetailWrapper />}
        />
        <Route path="post-job" element={<RecruiterPostJobWrapper />} />
        <Route path="jobs/:id" element={<JobViewWrapper />} />
        {viStaffRoutes(true)}
        <Route
          path="*"
          element={<UnderConstruction pageName="Recruiter Feature" />}
        />
      </Route>

      {/* Hiring Manager */}
      <Route
        path="/hiring"
        element={
          <ProtectedRoute allowedRoles={["hiring-manager"]}>
            <DashboardLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<HiringManagerDashboard />} />
        <Route path="requisitions" element={<RequisitionApprovals />} />
        <Route
          path="requisitions/new"
          element={
            <NewRequisitionPage
              onBack={() => navigate("/hiring/requisitions")}
              onSuccess={() => navigate("/hiring/requisitions")}
            />
          }
        />
        <Route
          path="shortlisting"
          element={
            <ShortlistingPage
              onViewCandidate={(id) =>
                navigate(`/hiring/candidate-detail/${id}`)
              }
            />
          }
        />
        <Route
          path="candidate-detail/:id"
          element={<HMCandidateDetailWrapper />}
        />
        {/* SEC-3 Q1 (I5): the HM's jobs list. */}
        <Route path="jobs" element={<HiringJobsPage />} />
        <Route path="jobs/:id" element={<JobViewWrapper />} />
        <Route path="approvals" element={<OfferApprovalPage />} />
        <Route path="interviews" element={<InterviewsPage />} />
        {viStaffRoutes(false)}
        <Route
          path="*"
          element={<UnderConstruction pageName="Hiring Manager Feature" />}
        />
      </Route>

      {/* Catch-all */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Video interview candidate flow (VI5.1): public, the opaque token is
            the only authorisation. Outside AuthProvider (no auth listener or
            Users read starts here), ProtectedRoute and DashboardLayout. */}
        {ViCandidatePage && (
          <Route
            path="/vi/:token"
            element={
              <React.Suspense fallback={null}>
                <ViCandidatePage />
              </React.Suspense>
            }
          />
        )}
        <Route
          path="*"
          element={
            <AuthProvider>
              <AppRoutes />
            </AuthProvider>
          }
        />
      </Routes>
      <Toaster richColors closeButton position="top-right" />
      <DialogHost />
    </BrowserRouter>
  );
}
