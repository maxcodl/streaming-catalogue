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

// One catalog per type, "Max's Catalog". Its filter picks language and list,
// e.g. "Malayalam - 1990s". No filter = "All - Popular".
const ID = 'max';
const ALL = 'All';
const sortNames = Object.keys(filters('x'));
const results = {}; // `${type}|${lang}|${sort}` -> metas
const jobs = [];
for (const [, [lang, langQ]] of Object.entries(LANGS))
  for (const [type, [, , dateKey]] of Object.entries(TYPES))
    for (const [sort, [q, pages]] of Object.entries(filters(dateKey))) {
      const without = [langQ.without_genres, type === 'series' && '10764,10767'].filter(Boolean).join(',');
      const query = { ...langQ, ...q };
      if (without) query.without_genres = without; else delete query.without_genres;
      jobs.push({ key: `${type}|${lang}|${sort}`, type, query, pages });
    }

await pool(jobs, 3, async ({ key, type, query, pages }) => {
  results[key] = await fetchMetas(type, query, pages);
  console.log(`${key}: ${results[key].length}`);
});

// "All": every language mixed, one from each in turn.
const langNames = Object.values(LANGS).map(([n]) => n);
for (const type of Object.keys(TYPES))
  for (const sort of sortNames) {
    const lists = langNames.map(l => results[`${type}|${l}|${sort}`]);
    const seen = new Set(), mixed = [];
    for (let i = 0; i < Math.max(...lists.map(l => l.length)); i++)
      for (const l of lists) if (l[i] && !seen.has(l[i].id)) { seen.add(l[i].id); mixed.push(l[i]); }
    results[`${type}|${ALL}|${sort}`] = mixed;
  }

// ---- Anime by genre from AniList, matched to IMDb ids via the Fribb anime-lists map ----
const ANIME_GENRES = ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'];
const ANIME_COMBOS = [['Fantasy', 'Slice of Life'], ['Action', 'Fantasy'], ['Adventure', 'Fantasy'], ['Romance', 'Comedy'], ['Romance', 'Slice of Life'], ['Romance', 'Drama'],
  ['Comedy', 'Slice of Life'], ['Action', 'Sci-Fi'], ['Mystery', 'Psychological'], ['Action', 'Supernatural'], ['Sports', 'Drama'], ['Horror', 'Mystery']];
const animeOptions = ['Popular', ...ANIME_GENRES, ...ANIME_COMBOS.map(c => c.join(' + '))];

const fribb = await (await fetch('https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json')).json();
const animeMap = {};
for (const e of fribb) {
  const imdb = [].concat(e.imdb_id || []).find(x => /^tt\d+$/.test(x)); // string or array
  if (e.anilist_id && imdb) animeMap[e.anilist_id] = imdb;
}
await mkdir('docs', { recursive: true });
await writeFile('docs/anime-map.json', JSON.stringify(animeMap));

const ANI_QUERY = `query($p:Int,$g:[String],$f:[MediaFormat]){Page(page:$p,perPage:50){pageInfo{hasNextPage}
  media(type:ANIME,isAdult:false,genre_in:$g,format_in:$f,sort:POPULARITY_DESC){id title{english romaji} description(asHtml:false) coverImage{extraLarge} bannerImage startDate{year} averageScore}}}`;
async function anilist(variables) {
  for (let i = 0; ; i++) {
    const r = await fetch('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: ANI_QUERY, variables }) }).catch(() => null);
    if (r?.ok) { await new Promise(s => setTimeout(s, 2100)); return (await r.json()).data.Page; } // stay under 30 requests a minute
    if (i > 5) throw new Error(`AniList ${r?.status}`);
    await new Promise(s => setTimeout(s, (Number(r?.headers.get('retry-after')) || 30) * 1000));
  }
}
const animeResults = {}; // `${type}|${option}` -> metas
for (const type of Object.keys(TYPES))
  for (const opt of animeOptions) {
    const seen = new Set(), metas = [];
    for (let p = 1; p <= 4; p++) {
      const page = await anilist({ p, g: opt === 'Popular' ? undefined : opt.split(' + '), f: type === 'movie' ? ['MOVIE'] : ['TV', 'TV_SHORT', 'ONA'] });
      for (const m of page.media) {
        const id = animeMap[m.id];
        if (!id || seen.has(id) || !m.coverImage?.extraLarge) continue;
        seen.add(id);
        metas.push({ id, type, name: m.title.english || m.title.romaji, poster: m.coverImage.extraLarge, background: m.bannerImage || undefined,
          description: (m.description || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
          releaseInfo: String(m.startDate?.year || ''), imdbRating: m.averageScore ? (m.averageScore / 10).toFixed(1) : undefined });
      }
      if (!page.pageInfo.hasNextPage) break;
    }
    animeResults[`${type}|${opt}`] = metas;
    console.log(`anime ${type} ${opt}: ${metas.length}`);
  }

await rm('docs/catalog', { recursive: true, force: true });
for (const type of Object.keys(TYPES)) {
  const dir = `docs/catalog/${type}/max-anime`;
  await mkdir(dir, { recursive: true });
  for (const opt of animeOptions) {
    const metas = animeResults[`${type}|${opt}`];
    for (let skip = 0; skip < Math.max(metas.length, 1); skip += PAGE) {
      const body = JSON.stringify({ metas: metas.slice(skip, skip + PAGE) });
      await writeFile(`${dir}/genre=${opt}${skip ? `&skip=${skip}` : ''}.json`, body);
      if (opt === 'Popular') await writeFile(skip ? `${dir}/skip=${skip}.json` : `${dir}.json`, body);
    }
  }
}
const options = [ALL, ...langNames].flatMap(l => sortNames.map(s => `${l} - ${s}`));
for (const type of Object.keys(TYPES)) {
  const dir = `docs/catalog/${type}/${ID}`;
  await mkdir(dir, { recursive: true });
  for (const opt of options) {
    const [lang, sort] = opt.split(' - ');
    const metas = results[`${type}|${lang}|${sort}`];
    const isDefault = lang === ALL && sort === 'Popular';
    for (let skip = 0; skip < Math.max(metas.length, 1); skip += PAGE) {
      const body = JSON.stringify({ metas: metas.slice(skip, skip + PAGE) });
      await writeFile(`${dir}/genre=${opt}${skip ? `&skip=${skip}` : ''}.json`, body);
      if (isDefault) await writeFile(skip ? `${dir}/skip=${skip}.json` : `${dir}.json`, body);
    }
  }
}

const manifest = {
  id: 'community.free.world-cinema',
  version: '3.1.0',
  name: "Max's Movie Catalog",
  logo: 'https://maxcodl.github.io/streaming-catalogue/logo.png',
  description: 'Malayalam, Hindi, Tamil, English, Japanese and Korean movies and series, plus anime. Filter by Popular, New, Iconic or decade. Lists only; streams come from your other add-ons.',
  resources: ['catalog'],
  types: ['movie', 'series'],
  catalogs: Object.keys(TYPES).flatMap(type => [
    { type, id: ID, name: "Max's Catalog", extra: [{ name: 'genre', options, isRequired: false }, { name: 'skip', isRequired: false }] },
    { type, id: 'max-anime', name: "Max's Anime", extra: [{ name: 'genre', options: animeOptions, isRequired: false }, { name: 'skip', isRequired: false }] },
  ]),
};
await writeFile('docs/manifest.json', JSON.stringify(manifest, null, 2));
await writeFile('docs/.nojekyll', '');
