// Builds a static Stremio/Nuvio catalog add-on into docs/ from TMDB lists.
// Run: node build.mjs (reads TMDB_KEY from .env or the environment)
//
// One catalog per language and type (e.g. "Malayalam Movies"). Each has a filter
// (Stremio "genre"): Popular (default), New, Iconic, or a decade. Files hold exactly
// 100 titles so Stremio's skip=100, 200... paging lines up.
import { mkdir, writeFile, rm } from 'node:fs/promises';

try { process.loadEnvFile(); } catch {} // local .env; GitHub uses a secret
const KEY = process.env.TMDB_KEY;
if (!KEY) throw new Error('Set TMDB_KEY');
const today = new Date().toISOString().slice(0, 10);
const PAGE = 100;

const LANGS = {
  ml: ['Malayalam', { with_original_language: 'ml' }],
  hi: ['Hindi', { with_original_language: 'hi' }],
  ta: ['Tamil', { with_original_language: 'ta' }],
  en: ['English', { with_original_language: 'en' }],
  ja: ['Japanese', { with_original_language: 'ja', without_genres: '16' }], // live action
  ko: ['Korean', { with_original_language: 'ko' }],
  anime: ['Anime', { with_original_language: 'ja', with_genres: '16' }],
};
const DECADES = [2020, 2010, 2000, 1990, 1980, 1970, 1960, 1950];
const TYPES = { movie: ['Movies', 'movie', 'primary_release_date'], series: ['Series', 'tv', 'first_air_date'] };

// filter name -> [TMDB query, pages of 20]
function filters(dateKey) {
  const f = {
    Popular: [{ sort_by: 'popularity.desc' }, 15],
    New: [{ sort_by: `${dateKey}.desc`, [`${dateKey}.lte`]: today, 'vote_count.gte': 5 }, 10],
    Iconic: [{ sort_by: 'vote_count.desc' }, 15],
  };
  for (const d of DECADES) f[`${d}s`] = [{ sort_by: 'vote_count.desc', [`${dateKey}.gte`]: `${d}-01-01`, [`${dateKey}.lte`]: `${d + 9}-12-31` }, 5];
  return f;
}

const bearer = KEY.length > 40; // v4 read token vs v3 key
// At most 30 requests in flight; TMDB allows about 40 per second.
let active = 0;
const waiting = [];
async function tmdb(path, q) {
  if (active >= 30) await new Promise(r => waiting.push(r));
  active++;
  try { return await tmdbRaw(path, q); } finally { active--; waiting.shift()?.(); }
}
async function tmdbRaw(path, q = {}) {
  const u = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  if (!bearer) u.searchParams.set('api_key', KEY);
  for (let i = 0; ; i++) {
    const r = await fetch(u, bearer ? { headers: { Authorization: `Bearer ${KEY}` } } : {}).catch(() => null);
    if (r?.ok) return r.json();
    if (i > 5 || (r && r.status !== 429 && r.status < 500)) throw new Error(`${r?.status} ${path}`);
    await new Promise(s => setTimeout(s, 1500 * (i + 1)));
  }
}

const imdbCache = new Map();
const imdbId = (kind, id) => {
  const k = `${kind}/${id}`;
  if (!imdbCache.has(k)) imdbCache.set(k, tmdb(`/${kind}/${id}/external_ids`).then(x => x.imdb_id).catch(() => null));
  return imdbCache.get(k);
};

async function fetchMetas(type, q, pages) {
  const kind = TYPES[type][1];
  const results = [];
  for (let page = 1; page <= pages; page++) {
    const r = await tmdb(`/discover/${kind}`, { ...q, page, include_adult: false });
    results.push(...r.results);
    if (page >= r.total_pages) break;
  }
  const ids = await Promise.all(results.map(m => imdbId(kind, m.id)));
  const seen = new Set();
  return results.flatMap((m, i) => {
    if (!ids[i] || !m.poster_path || seen.has(ids[i])) return [];
    seen.add(ids[i]);
    const date = m.release_date || m.first_air_date || '';
    return [{
      id: ids[i], type,
      name: m.title || m.name,
      poster: `https://image.tmdb.org/t/p/w342${m.poster_path}`,
      background: m.backdrop_path && `https://image.tmdb.org/t/p/w1280${m.backdrop_path}`,
      description: m.overview,
      releaseInfo: date.slice(0, 4),
      imdbRating: m.vote_average ? m.vote_average.toFixed(1) : undefined,
    }];
  });
}

// Limit parallel lists so TMDB is not flooded (each list already fetches ids in parallel).
async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await fn(queue.shift()); }));
}

await rm('docs/catalog', { recursive: true, force: true });
const catalogs = [];
const jobs = [];
for (const [code, [lang, langQ]] of Object.entries(LANGS)) {
  for (const [type, [typeName, , dateKey]] of Object.entries(TYPES)) {
    const id = `${code}-${type}`;
    const f = filters(dateKey);
    catalogs.push({ type, id, name: `${lang} ${typeName}`, extra: [
      { name: 'genre', options: Object.keys(f), isRequired: false },
      { name: 'skip', isRequired: false },
    ] });
    for (const [name, [q, pages]] of Object.entries(f)) jobs.push({ type, id, name, q: { ...langQ, ...q, without_genres: [langQ.without_genres, type === 'series' && '10764,10767'].filter(Boolean).join(',') || undefined }, pages });
  }
}

await pool(jobs, 3, async ({ type, id, name, q, pages }) => {
  if (!q.without_genres) delete q.without_genres;
  const metas = await fetchMetas(type, q, pages);
  const dir = `docs/catalog/${type}/${id}`;
  await mkdir(dir, { recursive: true });
  for (let skip = 0; skip < metas.length; skip += PAGE) {
    const extras = [name !== 'Popular' && `genre=${name}`, skip && `skip=${skip}`].filter(Boolean).join('&');
    await writeFile(extras ? `${dir}/${extras}.json` : `${dir}.json`, JSON.stringify({ metas: metas.slice(skip, skip + PAGE) }));
  }
  if (!metas.length && name === 'Popular') await writeFile(`${dir}.json`, '{"metas":[]}');
  console.log(`${id} ${name}: ${metas.length}`);
});

const manifest = {
  id: 'community.free.world-cinema',
  version: '2.0.0',
  name: "Max's Movie Catalog",
  description: 'Malayalam, Hindi, Tamil, English, Japanese and Korean movies and series, plus anime. Filter by Popular, New, Iconic or decade. Lists only; streams come from your other add-ons.',
  resources: ['catalog'],
  types: ['movie', 'series'],
  catalogs,
};
await writeFile('docs/manifest.json', JSON.stringify(manifest, null, 2));
await writeFile('docs/.nojekyll', '');
