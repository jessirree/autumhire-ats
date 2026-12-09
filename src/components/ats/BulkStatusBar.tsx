import { useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '../ui/button';
import { confirm } from '../ui/confirm-dialog';
import { useAuth } from '../../context/AuthContext';
import { Application, bulkMoveApplications, previewBulkMove } from '../../services/applicationService';
import {
  bulkActionsFor,
  confirmMessage,
  resultMessage,
  unavailableReason,
  type BulkAction,
} from '../../lib/bulkTransitions';

/**
 * The bulk actions a role has (C8b: the transition table in
 * lib/bulkTransitions, which the service enforces).
 */
export function bulkStatusActionsFor(role: string | undefined): BulkAction[] {
  return bulkActionsFor(role);
}

const PLACEHOLDER = 'Bulk Actions';
/** Skipped candidates named in the confirmation; the rest are counted. */
const NAMED_SKIPS = 8;

function skippedDescription(skipped: { candidateName: string; reason: string }[]): string | undefined {
  if (skipped.length === 0) return undefined;
  const named = skipped.slice(0, NAMED_SKIPS).map((s) => `${s.candidateName} (${s.reason})`);
  const more = skipped.length - named.length;
  return `Skipped: ${named.join(', ')}${more > 0 ? `, and ${more} more` : ''}.`;
}

interface BulkStatusBarProps {
  /** The selected rows the action applies to. The bar hides when empty. */
  selected: Application[];
  actions: BulkAction[];
  /** Hide the status select (e.g. while viewing archived files) but keep `children`. */
  showStatusActions?: boolean;
  /** Called after a move: clear the selection and reload. */
  onDone: () => void;
  /** Extra buttons on the right, e.g. Archive. */
  children?: ReactNode;
}

/**
 * The selected-candidates bar shared by the Applications page and the staff
 * job page: pick an action, Apply, confirm.
 *
 * C8b.2: an action none of the selected candidates can take is greyed out
 * with the reason (in the option text, and as its title); a move asks for
 * confirmation, naming who will be skipped and why; the result names the
 * moved and skipped counts.
 */
export function BulkStatusBar({ selected, actions, showStatusActions = true, onDone, children }: BulkStatusBarProps) {
  const { user } = useAuth();
  const [bulkAction, setBulkAction] = useState(PLACEHOLDER);
  const [busy, setBusy] = useState(false);
  // Disabling the button (busy) stops a double-click in practice; the ref
  // backs it up for any path where two calls land before a re-render.
  const inFlight = useRef(false);

  if (selected.length === 0) return null;

  const unavailable = new Map(actions.map((a) => [a.key, unavailableReason(selected, a, actions)]));
  // A choice made before the selection changed may no longer apply.
  const chosen = actions.find((a) => a.label === bulkAction && !unavailable.get(a.key));

  const handleApply = async () => {
    if (!user || inFlight.current) return;
    if (!chosen) {
      // Used to return silently, so "Apply Action" with no action picked
      // looked like the selected candidates simply could not be moved (C8).
      toast.error('Choose a bulk action first.');
      return;
    }
    // Busy guard: a second click while the batch was in flight re-ran the
    // move on the same stale rows and appended a duplicate statusHistory
    // entry to every one of them.
    inFlight.current = true;
    setBusy(true);
    try {
      // What the service would do with the candidates as stored now.
      const preview = await previewBulkMove(selected, chosen.key, user.role);
      if (preview.moved.length === 0) {
        // Someone else moved them meanwhile: say so and show the rows as stored.
        toast.warning(resultMessage(chosen, 0, preview.skipped));
        setBulkAction(PLACEHOLDER);
        onDone();
        return;
      }
      const ok = await confirm({
        title: confirmMessage(chosen, { move: preview.moved, skipped: preview.skipped }),
        // Capped: a select-all on a long list could otherwise push the
        // buttons off screen (audit C8b #1).
        description: skippedDescription(preview.skipped),
        confirmText: chosen.label,
        variant: chosen.to === 'rejected' ? 'destructive' : 'default',
      });
      if (!ok) return;
      // The service re-plans on fresh reads: the confirmation is advice,
      // the table is enforced there.
      const result = await bulkMoveApplications(selected, chosen.key, user.role, user);
      const message = resultMessage(chosen, result.moved.length, result.skipped);
      if (result.moved.length) toast.success(message);
      else toast.warning(message);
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
              value={chosen ? chosen.label : PLACEHOLDER}
              onChange={(e) => setBulkAction(e.target.value)}
              aria-label="Bulk action"
              className="px-3 py-1.5 text-sm border border-orange-200 rounded-lg bg-white font-medium text-gray-700 focus:outline-none focus:ring-2 focus:ring-autumn-primary/20"
            >
              <option value={PLACEHOLDER}>{PLACEHOLDER}</option>
              {actions.map((a) => {
                const why = unavailable.get(a.key);
                return (
                  <option key={a.key} value={a.label} disabled={!!why} title={why ?? undefined}>
                    {why ? `${a.label} (${why})` : a.label}
                  </option>
                );
              })}
            </select>
            <Button
              onClick={handleApply}
              size="sm"
              disabled={busy || !chosen}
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
