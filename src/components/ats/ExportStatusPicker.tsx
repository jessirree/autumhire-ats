import { ChevronDown, Filter } from 'lucide-react';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import type { ApplicationStatus } from '../../services/applicationService';
import { APPLICATION_STATUS_LABELS } from '../../lib/statusLabel';
import { statusSelectionLabel } from '../../lib/exportByStatus';

const STATUSES = Object.keys(APPLICATION_STATUS_LABELS) as ApplicationStatus[];

interface ExportStatusPickerProps {
  /** Empty = all statuses. */
  value: ApplicationStatus[];
  onChange: (next: ApplicationStatus[]) => void;
  className?: string;
}

/**
 * C14: which statuses the CSV and Excel exports include. Multi-select,
 * default all (an empty selection). Sits next to the export buttons.
 */
export function ExportStatusPicker({ value, onChange, className }: ExportStatusPickerProps) {
  const toggle = (s: ApplicationStatus, on: boolean) =>
    onChange(on ? [...value.filter((x) => x !== s), s] : value.filter((x) => x !== s));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className={`gap-2 ${className ?? ''}`} aria-label={`Export statuses: ${statusSelectionLabel(value)}`}>
          <Filter className="size-4" />
          Export: {statusSelectionLabel(value)}
          <ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 p-3">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Statuses to export</p>
        <div className="space-y-2" role="group" aria-label="Statuses to export">
          {STATUSES.map((s) => (
            <label key={s} className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox
                checked={value.includes(s)}
                onCheckedChange={(c) => toggle(s, c === true)}
                aria-label={APPLICATION_STATUS_LABELS[s]}
              />
              {APPLICATION_STATUS_LABELS[s]}
            </label>
          ))}
        </div>
        <button
          type="button"
          className="mt-3 text-xs text-autumn-primary hover:underline disabled:text-muted-foreground disabled:no-underline"
          disabled={value.length === 0}
          onClick={() => onChange([])}
        >
          All statuses
        </button>
      </PopoverContent>
    </Popover>
  );
}
