import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "../../components/ui/button";
import { confirm, promptText } from "../../components/ui/confirm-dialog";
import { StatusBadge } from "../../components/ats/StatusBadge";
import {
  Search,
  Filter,
  Plus,
  Users,
  CalendarDays,
  ExternalLink,
  Briefcase,
  RefreshCw,
  XCircle,
  Share2,
  Rss,
  Linkedin,
  Copy,
  MessageCircle,
  Archive,
  ArchiveRestore,
  Pencil,
  Ban,
  Eye,
} from "lucide-react";
import {
  regenerateJobsFeed,
  jobPublicUrl,
  linkedInShareUrl,
  twitterShareUrl,
  whatsAppShareUrl,
} from "../../services/feedService";
import {
  Job,
  getJobs,
  closeJob,
  cancelJob,
  reopenJob,
  setJobsArchived,
} from "../../services/jobService";
import {
  Application,
  getAllApplications,
} from "../../services/applicationService";
import { useAuth } from "../../context/AuthContext";
import { DownloadCvsButton } from "../../components/ats/DownloadCvsButton";
import { SortableHeader } from "../../components/ats/SortableHeader";
import { sortRows, useTableSort, SortColumn } from "../../lib/tableSort";

interface JobAdvertsPageProps {
  onViewApplications: (jobId: string) => void;
  onCreateAdvert: () => void;
  onEditAdvert?: (jobId: string) => void;
  /** I4.1 (C6): the read-only staff job page. */
  onViewJob?: (jobId: string) => void;
}

interface PipelineStats {
  total: number;
  longlisted: number;
  shortlisted: number;
  interviewed: number;
  rejected: number;
}

function statsForJob(
  jobId: string,
  applications: Application[],
): PipelineStats {
  const apps = applications.filter((a) => a.jobId === jobId);
  return {
    total: apps.length,
    longlisted: apps.filter((a) => a.status === "longlisted").length,
    shortlisted: apps.filter((a) => a.status === "shortlisted").length,
    interviewed: apps.filter((a) => a.status === "interview").length,
    rejected: apps.filter(
      (a) => a.status === "rejected" || a.status === "regretted",
    ).length,
  };
}

type SortKey = "title" | "status" | "closingDate" | "totalApplications";

export function JobAdvertsPage({
  onViewApplications,
  onCreateAdvert,
  onEditAdvert,
  onViewJob,
}: JobAdvertsPageProps) {
  const { user } = useAuth();
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const { sortKey, sortDir, toggleSort } = useTableSort<SortKey>("title", "asc", ["title", "status"]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shareJobId, setShareJobId] = useState<string | null>(null);
  const [feedBusy, setFeedBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [archiving, setArchiving] = useState(false);

  const handleRssFeed = async () => {
    setFeedBusy(true);
    try {
      const url = await regenerateJobsFeed();
      let copied = true;
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        copied = false;
      }
      toast.success(
        copied
          ? `RSS feed updated and URL copied to clipboard:\n${url}\n\nPaste it into LinkedIn/X automation tools or any RSS reader.`
          : `RSS feed updated:\n${url}\n\nCopy the URL manually (clipboard access was blocked), then paste it into your RSS reader.`,
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to generate feed.");
    } finally {
      setFeedBusy(false);
    }
  };

  const handleCopyLink = async (job: Job) => {
    setShareJobId(null);
    try {
      await navigator.clipboard.writeText(jobPublicUrl(job.id));
      toast.success("Public link copied to clipboard.");
    } catch {
      toast.error("Could not copy the link — clipboard access was blocked.");
    }
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [jobList, appList] = await Promise.all([
        getJobs(showArchived, user ?? undefined),
        getAllApplications(),
      ]);
      setJobs(showArchived ? jobList.filter((j) => j.archived) : jobList);
      setApplications(appList);
    } catch (err: any) {
      setError(err?.message || "Failed to load job adverts.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSelected([]);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showArchived]);

  // Drop selections when the visible set changes so a bulk archive can never
  // act on rows the user can no longer see.
  useEffect(() => {
    setSelected([]);
  }, [searchTerm, statusFilter]);

  // The public RSS feed is a separate Storage file; if regenerating it fails
  // after a status change, the withdrawn job would stay in the feed, so say so.
  const refreshFeedAfter = (action: string) => {
    regenerateJobsFeed().catch((err: unknown) =>
      toast.warning(
        `The advert was ${action}, but the public RSS feed could not be updated${err instanceof Error ? ` (${err.message})` : ""}. Use "RSS Feed" to retry.`,
      ),
    );
  };

  const handleClose = async (job: Job) => {
    if (!user) return;
    if (
      !(await confirm({
        title: `Close "${job.title}"?`,
        description: "Candidates will no longer be able to apply.",
        variant: "destructive",
      }))
    )
      return;
    try {
      await closeJob(job.id, user);
      toast.success(`"${job.title}" closed.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to close the advert.");
      load(); // the status write may have landed before the audit write failed
      return;
    }
    refreshFeedAfter("closed");
    load();
  };

  const handleCancel = async (job: Job) => {
    if (!user) return;
    if (
      !(await confirm({
        title: `Cancel "${job.title}"?`,
        description:
          "The advert is withdrawn from the job board and marked Cancelled. Existing applications are kept.",
        confirmText: "Cancel job",
        cancelText: "Keep job",
        variant: "destructive",
      }))
    )
      return;
    try {
      await cancelJob(job.id, user);
      toast.success(`"${job.title}" cancelled.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to cancel the advert.");
      load(); // the status write may have landed before the audit write failed
      return;
    }
    refreshFeedAfter("cancelled");
    load();
  };

  const handleReopen = async (job: Job) => {
    if (!user) return;
    const newDate = await promptText({
      title: "New closing date (YYYY-MM-DD), or leave blank to keep none:",
      defaultValue: "",
    });
    if (newDate === null) return; // cancelled — don't reopen (blank string still reopens with no deadline)
    await reopenJob(job.id, newDate || undefined, user);
    regenerateJobsFeed().catch(() => {});
    load();
  };

  // Pipeline totals are computed per job for the stats cells anyway; reused
  // here so sorting by application count doesn't redo that work per compare.
  const totalsByJobId = new Map(jobs.map((j) => [j.id, statsForJob(j.id, applications).total]));

  const SORT_COLUMNS: Record<SortKey, SortColumn<Job>> = {
    title: { getValue: (j) => j.title, type: "string" },
    status: { getValue: (j) => j.status, type: "string" },
    // YYYY-MM-DD sorts correctly as a plain string compare — no need to parse it.
    closingDate: { getValue: (j) => j.closingDate || null, type: "string" },
    totalApplications: { getValue: (j) => totalsByJobId.get(j.id) ?? 0 },
  };

  const filteredAdverts = sortRows(
    jobs.filter((job) => {
      const matchesSearch =
        job.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        job.referenceNumber.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesStatus =
        statusFilter === "all" ||
        job.status.toLowerCase() === statusFilter.toLowerCase();
      return matchesSearch && matchesStatus;
    }),
    SORT_COLUMNS,
    sortKey,
    sortDir
  );

  const toggleSelect = (id: string) =>
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );

  const toggleSelectAll = () =>
    setSelected((prev) =>
      prev.length === filteredAdverts.length
        ? []
        : filteredAdverts.map((j) => j.id),
    );

  const handleArchiveSelected = async (archived: boolean) => {
    if (!user || selected.length === 0) return;
    setArchiving(true);
    try {
      await setJobsArchived(selected, archived, user);
      toast.success(
        `${selected.length} advert(s) ${archived ? "archived" : "restored to active"}.`,
      );
      setSelected([]);
      regenerateJobsFeed().catch(() => {});
      load();
    } catch (err: any) {
      toast.error(err?.message || "Failed to update archive status.");
    } finally {
      setArchiving(false);
    }
  };

  return (
    <div className="p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex justify-between items-center bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-autumn-charcoal mb-2">
            Job Adverts
          </h1>
          <p className="text-gray-500">
            Manage your published job postings and their visibility.
          </p>
        </div>
        <div className="flex gap-3">
          <Button
            variant="outline"
            className={`gap-2 rounded-xl ${showArchived ? "bg-orange-50 text-autumn-primary border-autumn-primary/40" : ""}`}
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived ? (
              <ArchiveRestore className="size-4" />
            ) : (
              <Archive className="size-4" />
            )}
            {showArchived ? "Viewing Archived" : "Show Archived"}
          </Button>
          <Button
            variant="outline"
            className="gap-2 rounded-xl"
            disabled={feedBusy}
            onClick={handleRssFeed}
          >
            <Rss className="size-4" />
            {feedBusy ? "Generating…" : "RSS Feed"}
          </Button>
          <Button
            onClick={onCreateAdvert}
            className="bg-autumn-primary hover:bg-autumn-dark text-white gap-2 rounded-xl"
          >
            <Plus className="size-4" />
            Create Advert
          </Button>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex gap-4 bg-gray-50/50">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search adverts..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary transition-all"
            />
          </div>
          <div className="relative">
            <Filter className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="pl-10 pr-8 py-2 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-autumn-primary/20 focus:border-autumn-primary appearance-none bg-white font-medium text-gray-700"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="pending">Pending</option>
              <option value="draft">Draft</option>
              <option value="closed">Closed</option>
              <option value="re-advertised">Re-advertised</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
        </div>

        {selected.length > 0 && (
          <div className="flex items-center gap-4 p-4 bg-orange-50/50 border-b border-orange-100">
            <span className="text-sm font-semibold text-autumn-charcoal">
              {selected.length} advert{selected.length > 1 ? "s" : ""} selected
            </span>
            <div className="ml-auto">
              <Button
                onClick={() => handleArchiveSelected(!showArchived)}
                size="sm"
                variant="outline"
                disabled={archiving}
                className="rounded-lg h-9 gap-2 border-gray-300"
              >
                {showArchived ? (
                  <ArchiveRestore className="size-4" />
                ) : (
                  <Archive className="size-4" />
                )}
                {showArchived ? "Unarchive selected" : "Archive selected"}
              </Button>
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50/80 border-b border-gray-100">
              <tr>
                <th className="px-6 py-4 text-left w-12">
                  <input
                    type="checkbox"
                    checked={
                      selected.length === filteredAdverts.length &&
                      filteredAdverts.length > 0
                    }
                    onChange={toggleSelectAll}
                    className="size-4 rounded border-gray-300 text-autumn-primary focus:ring-autumn-primary"
                    aria-label="Select all adverts"
                  />
                </th>
                <SortableHeader label="Job Details" sortKey="title" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortableHeader label="Pipeline Stats" sortKey="totalApplications" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                  Hiring Team
                </th>
                <SortableHeader label="Status" sortKey="status" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortableHeader label="Closing Date" sortKey="closingDate" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <th className="px-6 py-4 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {loading && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-6 py-12 text-center text-gray-500"
                  >
                    Loading adverts…
                  </td>
                </tr>
              )}
              {!loading && error && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-6 py-12 text-center"
                  >
                    <p className="text-red-600 font-medium mb-3">{error}</p>
                    <Button variant="outline" size="sm" onClick={load}>Retry</Button>
                  </td>
                </tr>
              )}
              {!loading &&
                !error &&
                filteredAdverts.map((job) => {
                  const stats = statsForJob(job.id, applications);
                  return (
                    <tr
                      key={job.id}
                      className="hover:bg-orange-50/30 transition-colors group"
                    >
                      <td className="px-6 py-4">
                        <input
                          type="checkbox"
                          checked={selected.includes(job.id)}
                          onChange={() => toggleSelect(job.id)}
                          className="size-4 rounded border-gray-300 text-autumn-primary focus:ring-autumn-primary"
                          aria-label={`Select ${job.title}`}
                        />
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex flex-col">
                          <span className="text-sm font-bold text-gray-900">
                            {job.title}
                            {job.isConfidential && (
                              <span className="ml-2 text-[10px] uppercase text-purple-600 font-bold">
                                Confidential
                              </span>
                            )}
                            {job.advertType === "internal" && (
                              <span className="ml-2 text-[10px] uppercase text-blue-600 font-bold">
                                Internal
                              </span>
                            )}
                          </span>
                          <span className="text-xs text-gray-500">
                            {job.referenceNumber} • {job.location || "—"}
                          </span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex gap-4 text-xs mt-1">
                          <div
                            className="flex flex-col items-center"
                            title="Total Applications"
                          >
                            <span className="font-semibold text-gray-700">
                              {stats.total}
                            </span>
                            <span className="text-gray-400 text-[10px] uppercase">
                              Total
                            </span>
                          </div>
                          <div
                            className="flex flex-col items-center"
                            title="Longlisted"
                          >
                            <span className="font-semibold text-blue-600">
                              {stats.longlisted}
                            </span>
                            <span className="text-gray-400 text-[10px] uppercase">
                              Long
                            </span>
                          </div>
                          <div
                            className="flex flex-col items-center"
                            title="Shortlisted"
                          >
                            <span className="font-semibold text-amber-500">
                              {stats.shortlisted}
                            </span>
                            <span className="text-gray-400 text-[10px] uppercase">
                              Short
                            </span>
                          </div>
                          <div
                            className="flex flex-col items-center"
                            title="Interviewed"
                          >
                            <span className="font-semibold text-purple-600">
                              {stats.interviewed}
                            </span>
                            <span className="text-gray-400 text-[10px] uppercase">
                              Int
                            </span>
                          </div>
                          <div
                            className="flex flex-col items-center"
                            title="Rejected"
                          >
                            <span className="font-semibold text-red-500">
                              {stats.rejected}
                            </span>
                            <span className="text-gray-400 text-[10px] uppercase">
                              Rej
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex -space-x-2">
                          {(job.hiringTeam || []).map((member, idx) => (
                            <div
                              key={idx}
                              className="size-8 rounded-full bg-orange-100 border-2 border-white flex items-center justify-center text-xs font-bold text-autumn-charcoal"
                              title={`${member.role}: ${member.name}`}
                            >
                              {member.name.charAt(0)}
                            </div>
                          ))}
                          {(job.hiringTeam || []).length === 0 && (
                            <span className="text-xs text-gray-400">—</span>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <StatusBadge
                          status={job.status.toLowerCase()}
                          size="sm"
                        />
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center gap-2 text-sm text-gray-600">
                          <CalendarDays className="size-4 text-gray-400" />
                          {job.closingDate || "No deadline"}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-right text-sm">
                        <div className="flex items-center justify-end gap-2">
                          {onViewJob && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 gap-2 border-gray-200 hover:bg-gray-50 hover:text-autumn-primary"
                              onClick={() => onViewJob(job.id)}
                              aria-label={`View ${job.title}`}
                            >
                              <Eye className="size-4" />
                              View
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-8 gap-2 border-gray-200 hover:bg-gray-50 hover:text-autumn-primary"
                            onClick={() => onViewApplications(job.id)}
                          >
                            <Users className="size-4" />
                            Applications
                          </Button>
                          <DownloadCvsButton
                            className="h-8"
                            label="CVs"
                            job={{ id: job.id, referenceNumber: job.referenceNumber, title: job.title }}
                            applications={applications.filter((a) => a.jobId === job.id)}
                          />
                          {job.status === "Draft" && onEditAdvert && (
                            <button
                              onClick={() => onEditAdvert(job.id)}
                              className="text-gray-400 hover:text-autumn-primary transition-colors p-1.5 rounded-lg hover:bg-orange-50"
                              title="Edit draft advert"
                            >
                              <Pencil className="size-4" />
                            </button>
                          )}
                          {(job.status === "Active" ||
                            job.status === "Re-advertised") && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8"
                              onClick={() => handleClose(job)}
                              title="Close advert"
                            >
                              <XCircle className="size-4" />
                              Close
                            </Button>
                          )}
                          {job.status !== "Cancelled" && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 text-destructive hover:text-destructive"
                              onClick={() => handleCancel(job)}
                              title="Cancel job"
                            >
                              <Ban className="size-4" />
                              Cancel job
                            </Button>
                          )}
                          {job.status === "Closed" && (
                            <button
                              onClick={() => handleReopen(job)}
                              className="text-gray-400 hover:text-green-600 transition-colors p-1.5 rounded-lg hover:bg-green-50"
                              title="Re-open (re-advertise)"
                            >
                              <RefreshCw className="size-4" />
                            </button>
                          )}
                          {(job.status === "Active" ||
                            job.status === "Re-advertised") &&
                            job.advertType === "external" && (
                              <div className="relative">
                                <button
                                  onClick={() =>
                                    setShareJobId(
                                      shareJobId === job.id ? null : job.id,
                                    )
                                  }
                                  className="text-gray-400 hover:text-blue-600 transition-colors p-1.5 rounded-lg hover:bg-blue-50"
                                  title="Share advert"
                                >
                                  <Share2 className="size-4" />
                                </button>
                                {shareJobId === job.id && (
                                  <div className="absolute right-0 top-8 bg-white border border-gray-200 rounded-xl shadow-lg z-20 py-1 w-44 text-left">
                                    <a
                                      href={linkedInShareUrl(job.id)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="flex items-center gap-2 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
                                      onClick={() => setShareJobId(null)}
                                    >
                                      <Linkedin className="size-4 text-blue-600" />{" "}
                                      LinkedIn
                                    </a>
                                    <a
                                      href={twitterShareUrl(job)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="flex items-center gap-2 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
                                      onClick={() => setShareJobId(null)}
                                    >
                                      <Share2 className="size-4 text-gray-800" />{" "}
                                      X / Twitter
                                    </a>
                                    <a
                                      href={whatsAppShareUrl(job)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="flex items-center gap-2 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
                                      onClick={() => setShareJobId(null)}
                                    >
                                      <MessageCircle className="size-4 text-green-600" />{" "}
                                      WhatsApp
                                    </a>
                                    <button
                                      onClick={() => handleCopyLink(job)}
                                      className="w-full flex items-center gap-2 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
                                    >
                                      <Copy className="size-4 text-gray-500" />{" "}
                                      Copy link
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          <a
                            href={`/jobs/${job.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-gray-400 hover:text-autumn-primary transition-colors p-1.5 rounded-lg hover:bg-orange-50"
                            title="View public page"
                          >
                            <ExternalLink className="size-4" />
                          </a>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              {!loading && !error && filteredAdverts.length === 0 && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-6 py-12 text-center text-gray-500"
                  >
                    <Briefcase className="size-12 mx-auto text-gray-300 mb-3" />
                    <p className="text-lg font-medium text-gray-900">
                      No job adverts found
                    </p>
                    <p className="text-sm text-gray-500 mt-1">
                      Create your first advert or adjust the filters.
                    </p>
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
