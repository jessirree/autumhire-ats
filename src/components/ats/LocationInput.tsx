import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import { Command, CommandGroup, CommandItem, CommandList } from '../ui/command';
import { Popover, PopoverAnchor, PopoverContent } from '../ui/popover';
import { cn } from '../../lib/utils';
import { MIN_QUERY_LENGTH, matchLocations, toOptions, type LocationOption } from '../../lib/locationMatch';
import { loadLocationOptions } from '../../lib/locations';

interface LocationInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  className?: string;
  /**
   * Extra suggestions offered ahead of the built-in list, e.g. the job
   * board's own job locations ("Remote", "Multiple locations").
   */
  extraOptions?: string[];
  'aria-label'?: string;
}

/**
 * I4.5 (C2): a location field with type-ahead suggestions from the built-in
 * GeoNames list (countries and cities as "Nairobi, Kenya"). Suggestions
 * start at two characters, prefix matches first, accent-insensitive, with
 * arrow-key and Enter selection. Free text is always kept: a place not in
 * the list ("Remote", "Multiple locations") is just typed and left.
 * The list is fetched the first time the field is focused.
 */
export function LocationInput({
  id,
  value,
  onChange,
  placeholder,
  required,
  className,
  extraOptions,
  'aria-label': ariaLabel,
}: LocationInputProps) {
  const [options, setOptions] = useState<LocationOption[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [focused, setFocused] = useState(false);
  // Closed by Escape, a click elsewhere or a pick, until the next keystroke.
  const [dismissed, setDismissed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const extra = useMemo(() => toOptions(extraOptions ?? []), [extraOptions]);

  const ensureLoaded = () => {
    if (options || loadError) return;
    loadLocationOptions()
      .then(setOptions)
      .catch((err: unknown) => {
        // Free text still works; say so rather than failing silently.
        console.warn('Failed to load the location list', err);
        setLoadError(true);
      });
  };

  const suggestions = useMemo(() => {
    if (value.trim().length < MIN_QUERY_LENGTH) return [];
    const fromExtra = matchLocations(extra, value, 3);
    const fromList = options ? matchLocations(options, value, 8) : [];
    const seen = new Set(fromExtra.map((s) => s.toLowerCase()));
    return [...fromExtra, ...fromList.filter((s) => !seen.has(s.toLowerCase()))].slice(0, 8);
  }, [value, options, extra]);

  // Hide the list once the field holds exactly the one suggestion it offers.
  const exact = suggestions.length === 1 && suggestions[0] === value;
  // A failed list load opens the popover anyway, to say so (audit I4 #6).
  const showLoadError = loadError && value.trim().length >= MIN_QUERY_LENGTH;
  const open = focused && !dismissed && ((suggestions.length > 0 && !exact) || showLoadError);

  useEffect(() => {
    if (!focused) setDismissed(false);
  }, [focused]);

  // The highlighted suggestion is controlled here, not left to cmdk, which
  // moved its own highlight in an effect after the list changed: an Enter in
  // that gap found nothing highlighted and was lost (C2 flaked 2 in 5). It is
  // reset to the first suggestion during render whenever the list changes,
  // so it can never lag behind the list.
  const listKey = suggestions.join('\n');
  const [highlight, setHighlight] = useState({ listKey: '', value: '' });
  let active = highlight.value;
  if (highlight.listKey !== listKey) {
    active = suggestions[0] ?? '';
    setHighlight({ listKey, value: active });
  }
  // The list is found by the id of a wrapper: CommandList drops a ref
  // (React 18 function component) and cmdk overwrites an id on it.
  const listId = useId();

  const pick = (label: string) => {
    onChange(label);
    setDismissed(true);
    inputRef.current?.focus();
  };

  return (
    <Command
      shouldFilter={false}
      loop
      value={active}
      onValueChange={(v) => setHighlight({ listKey, value: v })}
      className={cn('overflow-visible bg-transparent', className)}
    >
      <Popover open={open} onOpenChange={(o) => !o && setDismissed(true)}>
        <PopoverAnchor asChild>
          <div className="relative">
            <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
            {/* A plain input, not cmdk's Input (which replaces the id, so the
                label's htmlFor would miss). Arrow keys and Enter still drive
                the list: cmdk handles them on the Command root. */}
            <input
              ref={inputRef}
              id={id}
              type="text"
              role="combobox"
              aria-expanded={open}
              aria-autocomplete="list"
              value={value}
              onChange={(e) => {
                onChange(e.target.value);
                setDismissed(false);
              }}
              onFocus={() => {
                setFocused(true);
                ensureLoaded();
              }}
              onBlur={() => setFocused(false)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setDismissed(true);
                if (e.key !== 'Enter') return;
                // Enter in this field never submits a surrounding form, with
                // the list open or closed.
                if (!open) {
                  // Closed: no form submit, and no hidden suggestion picked.
                  e.preventDefault();
                  e.stopPropagation();
                  return;
                }
                const highlighted = document.getElementById(listId)?.querySelector('[cmdk-item][data-selected="true"]');
                if (highlighted) {
                  // Leave it to cmdk, which picks the highlighted item and
                  // calls preventDefault itself. (It skips any key whose
                  // default is already prevented, so don't prevent it here.)
                  return;
                }
                // Open with nothing highlighted (should not happen now the
                // highlight is controlled; a fallback): take the first.
                e.preventDefault();
                e.stopPropagation();
                if (suggestions[0]) pick(suggestions[0]);
              }}
              placeholder={placeholder}
              required={required}
              aria-label={ariaLabel}
              autoComplete="off"
              className="w-full pl-9 pr-3 py-3 border border-border rounded-lg bg-white text-sm outline-none focus:ring-2 focus:ring-ring/20 focus:border-ring transition-all"
            />
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          className="p-0 w-[var(--radix-popover-trigger-width)] min-w-64"
          // Keep focus (and typing) in the field.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (inputRef.current && e.target instanceof Node && inputRef.current.contains(e.target)) e.preventDefault();
          }}
        >
          <div id={listId}>
            <CommandList>
              <CommandGroup>
                {suggestions.map((s) => (
                  <CommandItem key={s} value={s} onSelect={() => pick(s)}>
                    {s}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </div>
          {loadError && <p className="px-3 py-2 text-xs text-muted-foreground border-t border-border">The place list could not be loaded; type the location.</p>}
        </PopoverContent>
      </Popover>
    </Command>
  );
}
