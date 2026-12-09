// I4.5 (C2): matching for the location type-ahead. Pure functions, no data:
// the list itself (src/data/locations.json, GeoNames) is loaded on demand
// by src/lib/locations.ts so it stays out of the main bundle.

export const MIN_QUERY_LENGTH = 2;

/** Lower case, accents and punctuation spacing removed: "São Paulo" → "sao paulo". */
export function normalizeLocation(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export interface LocationOption {
  label: string;
  /** normalizeLocation(label), computed once. */
  norm: string;
}

export function toOptions(labels: readonly string[]): LocationOption[] {
  return labels.map((label) => ({ label, norm: normalizeLocation(label) }));
}

/**
 * Suggestions for what has been typed. Nothing under MIN_QUERY_LENGTH
 * characters. Labels that start with the query come first, then labels
 * where a later word starts with it ("york" → "New York, United States"),
 * then any other label containing it; each group keeps the list's own order
 * (largest population first). Accent-insensitive both ways.
 */
export function matchLocations(options: readonly LocationOption[], query: string, limit = 8): string[] {
  const q = normalizeLocation(query);
  if (q.length < MIN_QUERY_LENGTH) return [];
  const prefix: string[] = [];
  const wordPrefix: string[] = [];
  const contains: string[] = [];
  const seen = new Set<string>();
  for (const o of options) {
    if (seen.has(o.norm)) continue;
    if (o.norm.startsWith(q)) {
      prefix.push(o.label);
      seen.add(o.norm);
      if (prefix.length >= limit) break;
    } else if (wordPrefix.length < limit && (o.norm.includes(` ${q}`) || o.norm.includes(`,${q}`))) {
      wordPrefix.push(o.label);
      seen.add(o.norm);
    } else if (contains.length < limit && o.norm.includes(q)) {
      contains.push(o.label);
      seen.add(o.norm);
    }
  }
  return [...prefix, ...wordPrefix, ...contains].slice(0, limit);
}

/**
 * The public job board's location filter. Tolerant of free-text locations
 * saved before the type-ahead existed: a filter of "Nairobi, Kenya" matches
 * a job whose location is just "Nairobi" or "Nairobi CBD", and "Kenya"
 * matches "Nairobi, Kenya". A job that names a different country does not
 * match on the city alone ("Paris, France" is not "Paris, United States").
 */
export function locationMatchesFilter(jobLocation: string, filter: string): boolean {
  const f = normalizeLocation(filter);
  if (!f) return true;
  const j = normalizeLocation(jobLocation);
  if (j.includes(f)) return true;
  const [city, ...rest] = f.split(',').map((p) => p.trim()).filter(Boolean);
  if (!city || rest.length === 0 || !j.includes(city)) return false;
  if (!j.includes(',')) return true; // old free text with no country
  return rest.some((r) => j.includes(r));
}
