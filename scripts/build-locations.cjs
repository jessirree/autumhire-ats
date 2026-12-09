#!/usr/bin/env node
/**
 * I4.5 (C2): builds src/data/locations.json, the built-in list behind the
 * location type-ahead (src/components/ats/LocationInput.tsx). No Places API,
 * no key: the list ships with the app and is loaded on first focus.
 *
 * Source: GeoNames (https://www.geonames.org), licensed CC BY 4.0. Credit is
 * given in README.md and on the About page.
 *   - countryInfo.txt   every country, with its population
 *   - cities15000.zip   every place with population > 15,000
 *
 * Output (compact, ordered by population, largest first):
 *   {
 *     "attribution": "...",
 *     "countries": ["China", "India", ...],          // index → country name
 *     "entries":   [0, ["Shanghai", 0], 1, ...]       // a number is a country,
 *   }                                                 // [name, countryIndex] a city
 * The app shows a city as "Nairobi, Kenya" and a country as "Kenya".
 *
 * Usage: node scripts/build-locations.cjs [outFile]
 * Downloads into a fresh temporary folder, which is removed afterwards.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const JSZip = require('jszip');

const BASE = 'https://download.geonames.org/export/dump/';
const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'src', 'data', 'locations.json'));

function download(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'autumhire-build-locations' } }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`GET ${url}: HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

function parseCountries(text) {
  const byCode = new Map();
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const f = line.split('\t');
    const code = f[0];
    const name = f[4];
    const population = Number(f[7]) || 0;
    if (code && name) byCode.set(code, { name, population });
  }
  return byCode;
}

function parseCities(text, countriesByCode) {
  const cities = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const f = line.split('\t');
    const name = (f[1] || '').trim();
    const country = countriesByCode.get(f[8]);
    if (!name || !country) continue;
    cities.push({ name, countryName: country.name, population: Number(f[14]) || 0 });
  }
  return cities;
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'geonames-'));
  try {
    console.log('Downloading countryInfo.txt and cities15000.zip from GeoNames…');
    const [countryBuf, zipBuf] = await Promise.all([download(`${BASE}countryInfo.txt`), download(`${BASE}cities15000.zip`)]);
    fs.writeFileSync(path.join(tmp, 'countryInfo.txt'), countryBuf);
    fs.writeFileSync(path.join(tmp, 'cities15000.zip'), zipBuf);

    const zip = await JSZip.loadAsync(zipBuf);
    const entry = zip.file('cities15000.txt');
    if (!entry) throw new Error('cities15000.zip has no cities15000.txt');
    const citiesText = await entry.async('string');

    const countriesByCode = parseCountries(countryBuf.toString('utf8'));
    const cities = parseCities(citiesText, countriesByCode);

    const countries = [...countriesByCode.values()].sort((a, b) => b.population - a.population || a.name.localeCompare(b.name));
    const countryIndex = new Map(countries.map((c, i) => [c.name, i]));

    // One row per label: two GeoNames places with the same name in the same
    // country keep only the larger.
    const seen = new Set();
    const rows = [];
    for (const c of countries) rows.push({ population: c.population, label: c.name, value: countryIndex.get(c.name) });
    for (const c of cities.sort((a, b) => b.population - a.population)) {
      const key = `${c.name.toLowerCase()}|${c.countryName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ population: c.population, label: `${c.name}, ${c.countryName}`, value: [c.name, countryIndex.get(c.countryName)] });
    }
    rows.sort((a, b) => b.population - a.population || a.label.localeCompare(b.label));

    const out = {
      attribution: `GeoNames (https://www.geonames.org), CC BY 4.0. Built by scripts/build-locations.cjs on ${new Date().toISOString().slice(0, 10)} from countryInfo.txt and cities15000.`,
      countries: countries.map((c) => c.name),
      entries: rows.map((r) => r.value),
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(out));
    const kb = Math.round(fs.statSync(OUT).size / 1024);
    console.log(`Wrote ${OUT}: ${countries.length} countries, ${rows.length - countries.length} cities, ${kb} KB.`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
