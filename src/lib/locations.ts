// I4.5 (C2): the built-in location list, loaded with a dynamic import() the
// first time a location field is focused, so the ~0.5 MB GeoNames list is
// its own chunk and never in the main bundle.
import { toOptions, type LocationOption } from './locationMatch';

interface LocationsFile {
  attribution: string;
  countries: string[];
  /** A number is a country (index into `countries`); [name, countryIndex] is a city. */
  entries: (number | [string, number])[];
}

let cached: Promise<LocationOption[]> | null = null;

/** "Kenya" and "Nairobi, Kenya" labels, largest population first. Cached after the first call. */
export function loadLocationOptions(): Promise<LocationOption[]> {
  if (!cached) {
    cached = import('../data/locations.json')
      .then((m) => {
        const data = (m as { default: LocationsFile }).default;
        const labels = data.entries.map((e) => (typeof e === 'number' ? data.countries[e] : `${e[0]}, ${data.countries[e[1]]}`));
        return toOptions(labels);
      })
      .catch((err: unknown) => {
        cached = null; // let a later focus try again
        throw err;
      });
  }
  return cached;
}
