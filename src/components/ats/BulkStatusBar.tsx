import { useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '../ui/button';
import { useAuth } from '../../context/AuthContext';
import { Application, ApplicationStatus, bulkUpdateStatus, updateApplicationStatus } from '../../services/applicationService';
import { APPLICATION_STATUS_LABELS } from '../../lib/statusLabel';

export interface BulkStatusAction {
  label: string;
  status: ApplicationStatus;
  /** Only candidates at one of these statuses may be moved (all when absent). */
  from?: ApplicationStatus[];
  /** Move one by one with the candidate notified, as the Shortlisting page does. */
  notifyCandidate?: boolean;
}

export const BULK_STATUS_ACTIONS: BulkStatusAction[] = [
  { label: 'Move to Longlist', status: 'longlisted' },
  { label: 'Move to Shortlist', status: 'shortlisted' },
  { label: 'Move to Interview', status: 'interview' },
  { label: 'Reject Candidates', status: 'rejected' },
];

/** The candidates a hiring manager decides on, as on their Shortlisting page. */
export const HM_DECISION_STATUSES: ApplicationStatus[] = ['longlisted', 'shortlisted', 'rejected'];

/**
 * The bulk actions a role has today (I4.1). Hiring managers do what their
 * Shortlisting page lets them: shortlist or reject a longlisted, shortlisted
 * or rejected candidate, and a rejection sends the candidate the regret
 * notice. Admins and recruiters have the full Applications-page set.
 * Batch I5 (SEC-3) replaces this with the approved permission matrix.
 */
export function bulkStatusActionsFor(role: string | undefined): BulkStatusAction[] {
  if (role === 'admin' || role === 'recruiter') return BULK_STATUS_ACTIONS;
  if (role === 'hiring-manager') {
    return [
      { label: 'Move to Shortlist', status: 'shortlisted', from: HM_DECISION_STATUSES },
      { label: 'Reject Candidates', status: 'rejected', from: HM_DECISION_STATUSES, notifyCandidate: true },
    ];
  }
  return [];
}

/** The selected candidates an action may not move (empty when it may move all). */
export function blockedByAction(selected: Application[], action: BulkStatusAction): Application[] {
  const from = action.from;
  return from ? selected.filter((a) => !from.includes(a.status)) : [];
}

const PLACEHOLDER = 'Bulk Actions';

interface BulkStatusBarProps {
  /** The selected rows the action applies to. The bar hides when empty. */
  selected: Application[];
  actions: BulkStatusAction[];
  /** Hide the status select (e.g. while viewing archived files) but keep `children`. */
  showStatusActions?: boolean;
  /** Called after a successful move: clear the selection and reload. */
  onDone: () => void;
  /** Extra buttons on the right, e.g. Archive. */
  children?: ReactNode;
}

/**
 * The selected-candidates bar shared by the Applications page and the staff
 * job page: pick a status, Apply. Lifted out of ApplicationsPage unchanged.
 */
export function BulkStatusBar({ selected, actions, showStatusActions = true, onDone, children }: BulkStatusBarProps) {
  const { user } = useAuth();
  const [bulkAction, setBulkAction] = useState(PLACEHOLDER);
  const [busy, setBusy] = useState(false);
  // Disabling the button (busy) stops a double-click in practice; the ref
  // backs it up for any path where two calls land before a re-render.
  const inFlight = useRef(false);

  if (selected.length === 0) return null;

  const handleApply = async () => {
    if (!user || inFlight.current) return;
    const action = actions.find((a) => a.label === bulkAction);
    if (!action) {
      // Used to return silently, so "Apply Action" with no action picked
      // looked like the selected candidates simply could not be moved (C8).
      toast.error('Choose a bulk action first.');
      return;
    }
    const blocked = blockedByAction(selected, action);
    if (blocked.length > 0) {
      const allowed = (action.from ?? []).map((s) => APPLICATION_STATUS_LABELS[s]).join(', ');
      toast.error(
        `${blocked.length} of the selected candidates cannot be moved from their current stage. ` +
          `Select only ${allowed} candidates.`,
      );
      return;
    }
    // Busy guard: a second click while the batch was in flight re-ran
    // bulkUpdateStatus on the same stale rows and appended a duplicate
    // statusHistory entry to every one of them.
    inFlight.current = true;
    setBusy(true);
    try {
      if (action.notifyCandidate) {
        // One at a time so each candidate gets the notice (and its own audit entry).
        for (const app of selected) await updateApplicationStatus(app, action.status, user, undefined, true);
      } else {
        await bulkUpdateStatus(selected, action.status, user);
      }
      toast.success(`${selected.length} candidate(s) moved to ${APPLICATION_STATUS_LABELS[action.status]}.`);
      setBulkAction(PLACEHOLDER);
      onDone();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Bulk update failed.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-4 p-4 bg-orange-50/50 border-b border-orange-100">
      <span className="text-sm font-semibold text-autumn-charcoal">
        {selected.length} candidate{selected.length > 1 ? 's' : ''} selected
      </span>
      <div className="flex items-center gap-3 ml-auto">
        {showStatusActions && actions.length > 0 && (
          <>
            <select
              value={bulkAction}
              onChange={(e) => setBulkAction(e.target.value)}
              aria-label="Bulk action"
              className="px-3 py-1.5 text-sm border border-orange-200 rounded-lg bg-white font-medium text-gray-700 focus:outline-none focus:ring-2 focus:ring-autumn-primary/20"
            >
              <option value={PLACEHOLDER}>{PLACEHOLDER}</option>
              {actions.map((a) => (
                <option key={a.label} value={a.label}>{a.label}</option>
              ))}
            </select>
            <Button
              onClick={handleApply}
              size="sm"
              disabled={busy || bulkAction === PLACEHOLDER}
              className="bg-autumn-primary hover:bg-autumn-dark text-white rounded-lg h-9"
            >
              {busy && <Loader2 className="size-4 animate-spin" />}
              Apply Action
            </Button>
          </>
        )}
        {children}
      </div>
    </div>
  );
}
