// Builds a static Stremio/Nuvio catalog add-on into docs/ from TMDB lists.
// Run: TMDB_KEY=... node build.mjs
import { mkdir, writeFile } from 'node:fs/promises';

try { process.loadEnvFile(); } catch {} // local .env; GitHub uses a secret
const KEY = process.env.TMDB_KEY;
if (!KEY) throw new Error('Set TMDB_KEY');
const PAGES = 5; // 20 titles per page
const today = new Date().toISOString().slice(0, 10);

const LANGS = { ml: 'Malayalam', hi: 'Hindi', ta: 'Tamil', en: 'English', ja: 'Japanese', ko: 'Korean' };
const LISTS = [];
for (const [code, name] of Object.entries(LANGS)) {
  LISTS.push({ type: 'movie', id: `${code}-popular`, name: `${name} Popular`, q: { with_original_language: code, sort_by: 'popularity.desc' } });
  LISTS.push({ type: 'movie', id: `${code}-new`, name: `${name} New`, q: { with_original_language: code, sort_by: 'primary_release_date.desc', 'primary_release_date.lte': today, 'vote_count.gte': 5 } });
}
for (const code of ['ko', 'ja']) {
  LISTS.push({ type: 'series', id: `${code}-series`, name: `${LANGS[code]} Series`, q: { with_original_language: code, sort_by: 'popularity.desc', without_genres: '10764,10767' } }); // no reality/talk shows
}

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

async function build(list) {
  const kind = list.type === 'movie' ? 'movie' : 'tv';
  const results = [];
  for (let page = 1; page <= PAGES; page++) {
    const r = await tmdb(`/discover/${kind}`, { ...list.q, page, include_adult: false });
    results.push(...r.results);
    if (page >= r.total_pages) break;
  }
  const metas = [];
  for (let i = 0; i < results.length; i += 10) {
    const chunk = results.slice(i, i + 10);
    const ids = await Promise.all(chunk.map(m => imdbId(kind, m.id)));
    chunk.forEach((m, j) => {
      if (!ids[j] || !m.poster_path) return;
      const date = m.release_date || m.first_air_date || '';
      metas.push({
        id: ids[j],
        type: list.type,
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

const manifest = {
  id: 'community.free.world-cinema',
  version: '1.0.1',
  name: "Max's Movie Catalog",
  description: 'Popular and new Malayalam, Hindi, Tamil, English, Japanese and Korean titles. Lists only; streams come from your other add-ons.',
  resources: ['catalog'],
  types: ['movie', 'series'],
  catalogs: LISTS.map(({ type, id, name }) => ({ type, id, name })),
};

for (const list of LISTS) {
  const metas = await build(list);
  await mkdir(`docs/catalog/${list.type}`, { recursive: true });
  await writeFile(`docs/catalog/${list.type}/${list.id}.json`, JSON.stringify({ metas }));
  console.log(`${list.name}: ${metas.length}`);
}
await writeFile('docs/manifest.json', JSON.stringify(manifest, null, 2));
await writeFile('docs/.nojekyll', '');
