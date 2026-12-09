import { describe, it, expect } from 'vitest';
import { locationMatchesFilter, matchLocations, normalizeLocation, toOptions } from '../src/lib/locationMatch';

// C2: location type-ahead. A small list in population order, like the real one.
const LIST = toOptions([
  'India', 'Kenya', 'Nairobi, Kenya', 'São Paulo, Brazil', 'New York, United States', 'Nakuru, Kenya',
  'Mombasa, Kenya', 'Kisumu, Kenya', 'Naivasha, Kenya', 'Paris, France', 'Paris, United States', 'Bogotá, Colombia',
  'Sao Tome, Sao Tome and Principe', 'Kenitra, Morocco',
]);

describe('matchLocations (C2)', () => {
  it('suggests nothing under two characters', () => {
    expect(matchLocations(LIST, '')).toEqual([]);
    expect(matchLocations(LIST, 'n')).toEqual([]);
    expect(matchLocations(LIST, ' k ')).toEqual([]);
    expect(matchLocations(LIST, 'na').length).toBeGreaterThan(0);
  });

  it('puts prefix matches first, in list (population) order', () => {
    expect(matchLocations(LIST, 'na')).toEqual(['Nairobi, Kenya', 'Nakuru, Kenya', 'Naivasha, Kenya']);
    // "ke": Kenya and Kenitra start with it; the Kenyan cities only contain it later.
    const ke = matchLocations(LIST, 'ke');
    expect(ke.slice(0, 2)).toEqual(['Kenya', 'Kenitra, Morocco']);
    expect(ke).toContain('Nairobi, Kenya');
  });

  it('then a later word starting with it, before a plain substring', () => {
    expect(matchLocations(LIST, 'york')).toEqual(['New York, United States']);
    // "ris": no prefix, no word prefix; substring only.
    expect(matchLocations(LIST, 'ris')).toEqual(['Paris, France', 'Paris, United States']);
  });

  it('is accent-insensitive both ways', () => {
    expect(matchLocations(LIST, 'sao p')).toEqual(['São Paulo, Brazil']);
    expect(matchLocations(LIST, 'São')).toEqual(['São Paulo, Brazil', 'Sao Tome, Sao Tome and Principe']);
    expect(matchLocations(LIST, 'bogota')).toEqual(['Bogotá, Colombia']);
    expect(normalizeLocation('  São   PAULO ')).toBe('sao paulo');
  });

  it('respects the limit', () => {
    expect(matchLocations(LIST, 'ke', 2)).toHaveLength(2);
  });
});

describe('locationMatchesFilter (job board, C2)', () => {
  it('matches a job saved with the chosen label', () => {
    expect(locationMatchesFilter('Nairobi, Kenya', 'Nairobi, Kenya')).toBe(true);
  });

  it('matches old free-text values: city only, extra words, different case or accents', () => {
    expect(locationMatchesFilter('Nairobi', 'Nairobi, Kenya')).toBe(true);
    expect(locationMatchesFilter('Nairobi CBD', 'Nairobi, Kenya')).toBe(true);
    expect(locationMatchesFilter('sao paulo', 'São Paulo, Brazil')).toBe(true);
  });

  it('matches a country filter against a city in it', () => {
    expect(locationMatchesFilter('Mombasa, Kenya', 'Kenya')).toBe(true);
  });

  it('matches free text the filter was typed as ("Remote")', () => {
    expect(locationMatchesFilter('Remote', 'remote')).toBe(true);
  });

  it('does not match a different place', () => {
    expect(locationMatchesFilter('Mombasa, Kenya', 'Nairobi, Kenya')).toBe(false);
    expect(locationMatchesFilter('Paris, France', 'Paris, United States')).toBe(false);
    expect(locationMatchesFilter('Remote', 'Kenya')).toBe(false);
  });

  it('an empty filter matches everything', () => {
    expect(locationMatchesFilter('Anywhere', '  ')).toBe(true);
  });
});
