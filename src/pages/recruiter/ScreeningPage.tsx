import { Fragment, useState, useMemo, useEffect } from 'react';
import { toast } from 'sonner';
import { Search, AlertCircle, CheckCircle, XCircle, ChevronDown, ListOrdered } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { confirm, promptText } from '../../components/ui/confirm-dialog';
import { SortableHeader } from '../../components/ats/SortableHeader';
import { CandidateNameLink } from '../../components/ats/CandidateNameLink';
import { sortRows, useTableSort, SortColumn } from '../../lib/tableSort';
import { useAuth } from '../../context/AuthContext';
import {
  Application,
  getAllApplications,
  updateApplicationStatus,
  addPanelComment,
} from '../../services/applicationService';
import { getJobs, type ScreeningQuestion } from '../../services/jobService';
import { formatAnswerForDisplay } from '../../lib/answerFormat';
import { canRescoreAnswers } from '../../lib/permissions';
import { AnswerScoresEditor } from '../../components/ats/AnswerScoresEditor';

interface KnockoutQuestion {
  question: string;
  answer: string;
  passed: boolean;
}

interface ScreeningResult {
  id: string;
  candidateName: string;
  jobTitle: string;
  overallScore: number;
  knockoutQuestions: KnockoutQuestion[];
  status: 'pending' | 'passed' | 'failed';
  notes: string;
  application: Application;
}

// Derive a screening view from a real application: an answer "passes" when
// it earned points (or has no scoring configured but was answered).
function toScreeningResult(app: Application, questionTypes: Record<string, ScreeningQuestion['type']>): ScreeningResult {
  const knockoutQuestions: KnockoutQuestion[] = (app.answers ?? []).map((a) => ({
    question: a.question,
    // Date answers (C4) are shown formatted, e.g. "15 Mar 2027".
    answer: formatAnswerForDisplay(questionTypes[`${app.jobId}/${a.questionId}`], a.answer) || '—',
    passed: a.score === undefined ? !!a.answer.trim() : a.score > 0,
  }));
  const allPassed = knockoutQuestions.every((q) => q.passed);
  return {
    id: app.id,
    candidateName: app.candidateName,
    jobTitle: app.jobTitle,
    overallScore: app.prescreenScore,
    knockoutQuestions,
    status: app.status === 'applied' ? 'pending' : allPassed ? 'passed' : 'failed',
    notes: '',
    application: app,
  };
}

type SortKey = 'candidateName' | 'overallScore';

const SORT_COLUMNS: Record<SortKey, SortColumn<ScreeningResult>> = {
  candidateName: { getValue: (r) => r.candidateName, type: 'string' },
  overallScore: { getValue: (r) => r.overallScore },
};

export function ScreeningPage() {
  const { user } = useAuth();
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [expandedCandidate, setExpandedCandidate] = useState<string | null>(null);
  const [applications, setApplications] = useState<Application[]>([]);
  // "{jobId}/{questionId}" -> question type, for formatting answers.
  const [questionTypes, setQuestionTypes] = useState<Record<string, ScreeningQuestion['type']>>({});
  const [loading, setLoading] = useState(true);
  // Default matches the page's previous fixed behaviour: highest score first.
  const { sortKey, sortDir, toggleSort } = useTableSort<SortKey>('overallScore', 'desc', ['candidateName']);

  const load = () => {
    setLoading(true);
    Promise.all([getAllApplications(), getJobs(true, user ?? undefined)])
      .then(([apps, jobs]) => {
        // Screening looks at candidates still early in the pipeline.
        setApplications(apps.filter((a) => ['applied', 'longlisted'].includes(a.status)));
        const types: Record<string, ScreeningQuestion['type']> = {};
        for (const job of jobs) for (const q of job.questions ?? []) types[`${job.id}/${q.id}`] = q.type;
        setQuestionTypes(types);
      })
      .catch((err: unknown) => {
        console.error('Failed to load applications', err);
        toast.error(err instanceof Error ? err.message : 'Failed to load screening results.');
      })
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const screeningResults = useMemo(
    () => applications.map((app) => toScreeningResult(app, questionTypes)),
    [applications, questionTypes]
  );

  const filteredCandidates = useMemo(() => {
    const filtered = screeningResults.filter(result => {
      const matchesSearch = result.candidateName.toLowerCase().includes(searchTerm.toLowerCase()) ||
                            result.jobTitle.toLowerCase().includes(searchTerm.toLowerCase());

      const allPassed = result.knockoutQuestions.every((q) => q.passed);
      let matchesStatus = true;
      if (statusFilter === 'passed') matchesStatus = allPassed;
      if (statusFilter === 'failed') matchesStatus = !allPassed;
      if (statusFilter === 'pending') matchesStatus = result.status === 'pending';

      return matchesSearch && matchesStatus;
    });
    return sortRows(filtered, SORT_COLUMNS, sortKey, sortDir);
  }, [screeningResults, searchTerm, statusFilter, sortKey, sortDir]);

  const toggleExpand = (id: string) => {
    setExpandedCandidate(expandedCandidate === id ? null : id);
  };

  const handleMoveToShortlist = async (result: ScreeningResult) => {
    if (!user) return;
    try {
      await updateApplicationStatus(result.application, 'shortlisted', user, 'Passed screening');
      load();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to shortlist.');
    }
  };

  const handleReject = async (result: ScreeningResult) => {
    if (!user) return;
    if (!(await confirm({ title: `Reject ${result.candidateName}? They will be notified.`, variant: 'destructive' }))) return;
    try {
      await updateApplicationStatus(result.application, 'rejected', user, 'Did not pass screening', true);
      load();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to reject.');
    }
  };

  const handleAddNote = async (result: ScreeningResult) => {
    if (!user) return;
    const text = await promptText({ title: `Add a screening note for ${result.candidateName}:` });
    if (text?.trim()) {
      await addPanelComment(result.id, user, text.trim(), 'screening');
      toast.success('Note saved.');
    }
  };

  return (
    <div className="p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex justify-between items-center bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-autumn-charcoal mb-2">Screening Results</h1>
          <p className="text-gray-500">Review auto-scored candidate screening results and knockout stages independently of application forms.</p>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap gap-4 bg-gray-50/50">
          <div className="relative flex-1 min-w-[200px] max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search candidate or job..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary transition-all"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary bg-white text-gray-700 font-medium"
          >
            <option value="all">All Statuses</option>
            <option value="pending">Pending Review</option>
            <option value="passed">Passed Screening</option>
            <option value="failed">Failed / Knocked Out</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50/80 border-b border-gray-100">
              <tr>
                <SortableHeader label="Candidate / Job" sortKey="candidateName" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortableHeader
                  label={<span className="inline-flex items-center gap-2">Score Rank <ListOrdered className="size-3" /></span>}
                  sortKey="overallScore"
                  activeKey={sortKey}
                  dir={sortDir}
                  onSort={toggleSort}
                />
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Knockout Status</th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Screening Review</th>
                <th className="px-6 py-4 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">Actions</th>
                <th className="px-4 py-4 w-12 text-center text-xs font-semibold text-gray-500 uppercase tracking-wider">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {filteredCandidates.map((result) => (
                <Fragment key={`group-${result.id}`}>
                  <tr className="hover:bg-orange-50/30 transition-colors group">
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <CandidateNameLink applicationId={result.id} name={result.candidateName} className="font-bold text-gray-900" />
                        <span className="text-xs text-gray-500">{result.jobTitle}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2">
                         <span className="text-base font-bold text-gray-800 w-8">{result.overallScore}</span>
                         <div className="w-16 h-2 bg-gray-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${result.overallScore >= 80 ? 'bg-green-500' : result.overallScore >= 60 ? 'bg-amber-400' : 'bg-red-400'}`}
                            style={{ width: `${result.overallScore}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      {result.knockoutQuestions.every((q: KnockoutQuestion) => q.passed) ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-green-50 text-green-700 border border-green-200">
                          <CheckCircle className="size-3" /> Passed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-red-50 text-red-700 border border-red-200">
                          <XCircle className="size-3" /> Failed Rule
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-600">
                      {result.status.charAt(0).toUpperCase() + result.status.slice(1)}
                    </td>
                    <td className="px-6 py-4 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <Button 
                        size="sm" 
                        className={`h-8 ${result.knockoutQuestions.every((q: KnockoutQuestion) => q.passed) ? 'bg-autumn-primary hover:bg-autumn-dark text-white' : 'bg-gray-100 text-gray-400 cursor-not-allowed'} px-3`}
                        disabled={!result.knockoutQuestions.every((q: KnockoutQuestion) => q.passed)}
                        onClick={() => handleMoveToShortlist(result)}
                      >
                        Move to Shortlist
                      </Button>
                      <Button 
                        variant="outline" 
                        size="sm" 
                        className="h-8 border-gray-200 hover:text-red-600 hover:bg-red-50 hover:border-red-200 px-3"
                        onClick={() => handleReject(result)}
                      >
                        Reject
                      </Button>
                    </div>
                    </td>
                    <td className="px-4 py-4 text-center">
                      <button 
                        onClick={() => toggleExpand(result.id)}
                        aria-label={`Details for ${result.candidateName}`}
                        aria-expanded={expandedCandidate === result.id}
                        className={`p-1.5 rounded-lg transition-transform text-gray-400 hover:text-autumn-primary hover:bg-orange-50 ${expandedCandidate === result.id ? 'rotate-180' : ''}`}
                      >
                        <ChevronDown className="size-4" />
                      </button>
                    </td>
                  </tr>
                  {expandedCandidate === result.id && (
                    <tr className="bg-orange-50/20 border-b-2 border-orange-100">
                      <td colSpan={6} className="px-6 py-4">
                         <div className="grid grid-cols-2 gap-6 p-4 bg-white rounded-xl border border-gray-100 shadow-sm">
                            {/* JA-11 (I6.4): re-score answers during long listing, with the
                                same control as candidate detail (SEC-3 M16: recruiters, admins). */}
                            {canRescoreAnswers(user?.role) ? (
                            <div aria-label={`Re-score answers for ${result.candidateName}`} role="group">
                              <AnswerScoresEditor
                                application={result.application}
                                questionTypeOf={(questionId) => questionTypes[`${result.application.jobId}/${questionId}`]}
                                canEdit
                                by={user ?? null}
                                showPassMarks
                                onSaved={(saved) =>
                                  setApplications((prev) => prev.map((a) => (a.id === result.id ? { ...a, ...saved } : a)))
                                }
                              />
                            </div>
                            ) : (
                            <div>
                              <h4 className="font-semibold text-gray-900 mb-3 flex items-center gap-2">
                                <AlertCircle className="size-4 text-blue-500" />
                                Knockout Question Analysis
                              </h4>
                              <div className="space-y-3">
                                {result.knockoutQuestions.map((kq: KnockoutQuestion, idx: number) => (
                                  <div key={idx} className="p-3 bg-gray-50 rounded-lg border border-gray-100">
                                    <p className="text-sm font-medium text-gray-800 mb-1">{kq.question}</p>
                                    <div className="flex items-center justify-between">
                                      <p className="text-sm text-gray-600">Answer: <span className="italic">{kq.answer}</span></p>
                                      {kq.passed ? <CheckCircle className="size-4 text-green-500" /> : <XCircle className="size-4 text-red-500" />}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                            )}
                            <div>
                               <h4 className="font-semibold text-gray-900 mb-3">Recruiter Notes</h4>
                               <div className="p-3 bg-yellow-50/50 rounded-lg border border-yellow-100 min-h-[100px]">
                                 <p className="text-sm text-gray-700 italic">{result.notes}</p>
                               </div>
                               <Button 
                                 variant="outline" 
                                 size="sm" 
                                 className="mt-3 w-full bg-white border-orange-200 text-autumn-primary hover:bg-orange-50"
                                 onClick={() => handleAddNote(result)}
                               >
                                 Add Note
                               </Button>
                            </div>
                         </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {loading && (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-gray-500">Loading screening results…</td>
                </tr>
              )}
              {!loading && filteredCandidates.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-gray-500">
                    <ListOrdered className="size-12 mx-auto text-gray-300 mb-3" />
                    <p className="text-lg font-medium text-gray-900">No screening results found</p>
                    <p className="text-sm text-gray-500 mt-1">Try adjusting your filters or search term.</p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

