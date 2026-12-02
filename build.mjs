// Builds a static Stremio/Nuvio catalog add-on into docs/ from TMDB lists.
// Run: node build.mjs (reads TMDB_KEY from .env or the environment)
import { mkdir, writeFile } from 'node:fs/promises';

try { process.loadEnvFile(); } catch {} // local .env; GitHub uses a secret
const KEY = process.env.TMDB_KEY;
if (!KEY) throw new Error('Set TMDB_KEY');
const today = new Date().toISOString().slice(0, 10);

const LANGS = { ml: 'Malayalam', hi: 'Hindi', ta: 'Tamil', en: 'English', ja: 'Japanese', ko: 'Korean' };
const DECADES = [2020, 2010, 2000, 1990, 1980, 1970, 1960, 1950];
const decadeQ = d => ({ 'primary_release_date.gte': `${d}-01-01`, 'primary_release_date.lte': `${d + 9}-12-31` });

// Each list: one Stremio catalog. `decades` adds a year picker (Stremio "genre" filter).
const LISTS = [];
for (const [code, name] of Object.entries(LANGS)) {
  const lang = { with_original_language: code };
  LISTS.push({ type: 'movie', id: `${code}-popular`, name: `${name} Popular`, q: { ...lang, sort_by: 'popularity.desc' } });
  LISTS.push({ type: 'movie', id: `${code}-new`, name: `${name} New`, q: { ...lang, sort_by: 'primary_release_date.desc', 'primary_release_date.lte': today, 'vote_count.gte': 5 } });
  LISTS.push({ type: 'movie', id: `${code}-iconic`, name: `${name} Iconic`, q: { ...lang, sort_by: 'vote_count.desc' }, decades: true });
}
for (const code of ['ko', 'ja']) { // live action only: no animation, reality or talk shows
  LISTS.push({ type: 'series', id: `${code}-series`, name: `${LANGS[code]} Series`, q: { with_original_language: code, sort_by: 'popularity.desc', without_genres: '16,10764,10767' } });
}
const anime = { with_original_language: 'ja', with_genres: '16' };
LISTS.push(
  { type: 'series', id: 'anime-popular', name: 'Anime Popular', q: { ...anime, sort_by: 'popularity.desc' } },
  { type: 'series', id: 'anime-new', name: 'Anime New', q: { ...anime, sort_by: 'first_air_date.desc', 'first_air_date.lte': today, 'vote_count.gte': 5 } },
  { type: 'series', id: 'anime-iconic', name: 'Anime Iconic', q: { ...anime, sort_by: 'vote_count.desc' } },
  { type: 'movie', id: 'anime-movies', name: 'Anime Movies', q: { ...anime, sort_by: 'vote_count.desc' } },
);

const bearer = KEY.length > 40; // v4 read token vs v3 key
async function tmdb(path, q = {}) {
  const u = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  if (!bearer) u.searchParams.set('api_key', KEY);
  for (let i = 0; ; i++) {
    const r = await fetch(u, bearer ? { headers: { Authorization: `Bearer ${KEY}` } } : {});
    if (r.ok) return r.json();
    if (r.status !== 429 || i > 4) throw new Error(`${r.status} ${path}`);
    await new Promise(s => setTimeout(s, 2000));
  }
}

const imdbCache = new Map();
const imdbId = (kind, id) => {
  const k = `${kind}/${id}`;
  if (!imdbCache.has(k)) imdbCache.set(k, tmdb(`/${kind}/${id}/external_ids`).then(x => x.imdb_id).catch(() => null));
  return imdbCache.get(k);
};

async function fetchMetas(type, q, pages) {
  const kind = type === 'movie' ? 'movie' : 'tv';
  const results = [];
  for (let page = 1; page <= pages; page++) {
    const r = await tmdb(`/discover/${kind}`, { ...q, page, include_adult: false });
    results.push(...r.results);
    if (page >= r.total_pages) break;
  }
  const metas = [];
  for (let i = 0; i < results.length; i += 20) {
    const chunk = results.slice(i, i + 20);
    const ids = await Promise.all(chunk.map(m => imdbId(kind, m.id)));
    chunk.forEach((m, j) => {
      if (!ids[j] || !m.poster_path) return;
      const date = m.release_date || m.first_air_date || '';
      metas.push({
        id: ids[j],
        type,
        name: m.title || m.name,
        poster: `https://image.tmdb.org/t/p/w342${m.poster_path}`,
        background: m.backdrop_path && `https://image.tmdb.org/t/p/w1280${m.backdrop_path}`,
        description: m.overview,
        releaseInfo: date.slice(0, 4),
        imdbRating: m.vote_average ? m.vote_average.toFixed(1) : undefined,
      });
    });
  }
  return metas;
}

const save = async (path, metas) => {
  await mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  await writeFile(path, JSON.stringify({ metas }));
};

for (const list of LISTS) {
  const dir = `docs/catalog/${list.type}`;
  const metas = await fetchMetas(list.type, list.q, 5);
  await save(`${dir}/${list.id}.json`, metas);
  console.log(`${list.name}: ${metas.length}`);
  if (!list.decades) continue;
  for (const d of DECADES) {
    const m = await fetchMetas(list.type, { ...list.q, ...decadeQ(d) }, 3);
    await save(`${dir}/${list.id}/genre=${d}s.json`, m);
  }
}

const manifest = {
  id: 'community.free.world-cinema',
  version: '1.1.0',
  name: "Max's Movie Catalog",
  description: 'Popular, new and all-time iconic Malayalam, Hindi, Tamil, English, Japanese and Korean titles plus anime, with a decade picker. Lists only; streams come from your other add-ons.',
  resources: ['catalog'],
  types: ['movie', 'series'],
  catalogs: LISTS.map(({ type, id, name, decades }) => ({
    type, id, name,
    ...(decades && { extra: [{ name: 'genre', options: DECADES.map(d => `${d}s`), isRequired: false }] }),
  })),
};
await writeFile('docs/manifest.json', JSON.stringify(manifest, null, 2));
await writeFile('docs/.nojekyll', '');
