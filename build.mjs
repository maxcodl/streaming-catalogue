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
const MIN_VOTES = { ml: [25, 5], hi: [25, 5], ta: [25, 5] }; // regional catalogs have fewer TMDB votes

// filter name -> [TMDB query, pages of 20]
function filters(dateKey, minVotes = 200) {
  const f = {
    Popular: [{ sort_by: 'popularity.desc' }, 15],
    'Top Rated': [{ sort_by: 'vote_average.desc', 'vote_count.gte': minVotes }, 15],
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
const recCache = new Map();
const tmdbRecs = (kind, id) => {
  const k = `${kind}/${id}`;
  if (!recCache.has(k)) recCache.set(k, tmdb(`/${kind}/${id}/recommendations`, { page: 1 }).then(r => r.results || []).catch(() => []));
  return recCache.get(k);
};

const tmdbToMeta = new Map(); // `${kind}:${tmdbId}` -> meta
const genreOf = new Map(); // imdb id -> TMDB genre ids
const langOf = new Map(); // imdb id -> LANGS key of the first list that held it
const votesOf = new Map(); // imdb id -> TMDB vote_count (or scaled AniList popularity)

function toMeta(m, type, id) {
  if (!genreOf.has(id)) genreOf.set(id, m.genre_ids || []);
  votesOf.set(id, Math.max(votesOf.get(id) || 0, m.vote_count || 0));
  if (!langOf.has(id) && m.original_language) {
    const l = m.original_language === 'ja' && (m.genre_ids || []).includes(16) ? 'anime' : m.original_language;
    if (LANGS[l]) langOf.set(id, l);
  }
  const date = m.release_date || m.first_air_date || '';
  return {
    id, type,
    name: m.title || m.name,
    poster: `https://image.tmdb.org/t/p/w342${m.poster_path}`,
    background: m.backdrop_path && `https://image.tmdb.org/t/p/w1280${m.backdrop_path}`,
    description: m.overview,
    releaseInfo: date.slice(0, 4),
    imdbRating: m.vote_average ? m.vote_average.toFixed(1) : undefined,
  };
}

async function fetchMetas(type, q, pages, langCode) {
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
    const meta = toMeta(m, type, ids[i]);
    tmdbToMeta.set(`${kind}:${m.id}`, meta);
    if (!langOf.has(ids[i])) langOf.set(ids[i], langCode);
    return [meta];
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
// TMDB's own genre names per type. " & " becomes " + " because "&" splits Stremio's extra-path.
const genreName = n => n.replace(' & ', ' + ');
const SKIP_TV_GENRES = new Set([10764, 10767]); // reality, talk: already excluded from series lists
const genreIds = {};
const genreNames = {}; // id -> name, shipped to the web page
for (const [type, [, kind]] of Object.entries(TYPES)) {
  const list = (await tmdb(`/genre/${kind}/list`)).genres.filter(g => !(type === 'series' && SKIP_TV_GENRES.has(g.id)));
  genreIds[type] = list.map(g => [genreName(g.name), g.id]);
  for (const g of list) genreNames[g.id] = genreName(g.name);
}
const GENRE_PREFIX = 'genre:';
const genreLangs = Object.entries(LANGS).filter(([code]) => code !== 'anime'); // anime has its own AniList catalog

const jobs = [];
for (const [langCode, [lang, langQ]] of Object.entries(LANGS))
  for (const [type, [, , dateKey]] of Object.entries(TYPES)) {
    const minVotes = (MIN_VOTES[langCode] || [200, 100])[type === 'movie' ? 0 : 1];
    const without = [langQ.without_genres, type === 'series' && '10764,10767'].filter(Boolean).join(',');
    const job = (key, q, pages) => {
      const query = { ...langQ, ...q };
      if (without) query.without_genres = without; else delete query.without_genres;
      jobs.push({ key: `${type}|${lang}|${key}`, type, query, pages, langCode });
    };
    for (const [sort, [q, pages]] of Object.entries(filters(dateKey, minVotes))) job(sort, q, pages);
    if (langCode !== 'anime') for (const [name, id] of genreIds[type]) job(GENRE_PREFIX + name, { sort_by: 'popularity.desc', with_genres: id }, 5);
  }

await pool(jobs, 3, async ({ key, type, query, pages, langCode }) => {
  results[key] = await fetchMetas(type, query, pages, langCode);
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

// "All" for genre lists: every language except anime, one from each in turn.
for (const type of Object.keys(TYPES))
  for (const [name] of genreIds[type]) {
    const lists = genreLangs.map(([, [l]]) => results[`${type}|${l}|${GENRE_PREFIX}${name}`]);
    const seen = new Set(), mixed = [];
    for (let i = 0; i < Math.max(...lists.map(l => l.length)); i++)
      for (const l of lists) if (l[i] && !seen.has(l[i].id)) { seen.add(l[i].id); mixed.push(l[i]); }
    results[`${type}|${ALL}|${GENRE_PREFIX}${name}`] = mixed;
  }

// ---- Anime by genre from AniList, matched to IMDb ids via the Fribb anime-lists map ----
const ANIME_GENRES = ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'];
const ANIME_TAGS = ['Isekai', 'Reincarnation', 'School', 'Magic', 'Iyashikei']; // AniList tags, not genres
const ANIME_COMBOS = [['Isekai', 'Comedy'], ['Isekai', 'Fantasy'], ['Isekai', 'Action'], ['Isekai', 'Comedy', 'Slice of Life'], ['Reincarnation', 'Fantasy'], ['Fantasy', 'Slice of Life'], ['Action', 'Fantasy'], ['Adventure', 'Fantasy'], ['Romance', 'Comedy'], ['Romance', 'Slice of Life'], ['Romance', 'Drama'],
  ['Comedy', 'Slice of Life'], ['Action', 'Sci-Fi'], ['Mystery', 'Psychological'], ['Action', 'Supernatural'], ['Sports', 'Drama'], ['Horror', 'Mystery']];
const animeOptions = ['Popular', ...ANIME_GENRES, ...ANIME_TAGS, ...ANIME_COMBOS.map(c => c.join(' + '))];

const fribb = await (await fetch('https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json')).json();
const animeMap = {};
for (const e of fribb) {
  const imdb = [].concat(e.imdb_id || []).find(x => /^tt\d+$/.test(x)); // string or array
  if (e.anilist_id && imdb) animeMap[e.anilist_id] = imdb;
}
await mkdir('docs', { recursive: true });
await writeFile('docs/anime-map.json', JSON.stringify(animeMap));

const ANI_TO_TMDB = {
  movie: { Action: 28, Adventure: 12, Comedy: 35, Drama: 18, Fantasy: 14, Horror: 27, Music: 10402, Mystery: 9648, Romance: 10749, 'Sci-Fi': 878, Thriller: 53 },
  series: { Action: 10759, Adventure: 10759, Comedy: 35, Drama: 18, Fantasy: 10765, Horror: 27, Music: 10402, Mystery: 9648, Romance: 10749, 'Sci-Fi': 10765 },
};
const ANI_QUERY = `query($p:Int,$g:[String],$t:[String],$f:[MediaFormat]){Page(page:$p,perPage:50){pageInfo{hasNextPage}
  media(type:ANIME,isAdult:false,genre_in:$g,tag_in:$t,format_in:$f,sort:POPULARITY_DESC){id genres popularity title{english romaji} description(asHtml:false) coverImage{extraLarge} bannerImage startDate{year} averageScore
    recommendations(sort:RATING_DESC,perPage:15){nodes{mediaRecommendation{id}}}}}}`;
async function anilist(variables) {
  for (let i = 0; ; i++) {
    const r = await fetch('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: ANI_QUERY, variables }) }).catch(() => null);
    if (r?.ok) { await new Promise(s => setTimeout(s, 2100)); return (await r.json()).data.Page; } // stay under 30 requests a minute
    if (i > 5) throw new Error(`AniList ${r?.status}`);
    await new Promise(s => setTimeout(s, (Number(r?.headers.get('retry-after')) || 30) * 1000));
  }
}
const tagNames = new Set((await (await fetch('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: '{MediaTagCollection{name}}' }) })).json()).data.MediaTagCollection.map(t => t.name));
for (const t of ANIME_TAGS) if (!tagNames.has(t)) throw new Error(`Unknown AniList tag: ${t}`);
const animeResults = {}; // `${type}|${option}` -> metas
const related = {}; // imdbId -> [recImdbId, ...]
for (const type of Object.keys(TYPES))
  for (const opt of animeOptions) {
    const seen = new Set(), metas = [];
    for (let p = 1; p <= 4; p++) {
      const parts = opt === 'Popular' ? [] : opt.split(' + ');
      const genres = parts.filter(x => !ANIME_TAGS.includes(x)), tags = parts.filter(x => ANIME_TAGS.includes(x)); // AniList treats [] as "match nothing"
      const page = await anilist({ p, g: genres.length ? genres : undefined, t: tags.length ? tags : undefined, f: type === 'movie' ? ['MOVIE'] : ['TV', 'TV_SHORT', 'ONA'] });
      for (const m of page.media) {
        const id = animeMap[m.id];
        if (!id || seen.has(id) || !m.coverImage?.extraLarge) continue;
        seen.add(id);
        metas.push({ id, type, name: m.title.english || m.title.romaji, poster: m.coverImage.extraLarge, background: m.bannerImage || undefined,
          description: (m.description || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
          releaseInfo: String(m.startDate?.year || ''), imdbRating: m.averageScore ? (m.averageScore / 10).toFixed(1) : undefined });
        if (!genreOf.has(id)) {
          const mapped = new Set([16]);
          for (const g of m.genres || []) if (ANI_TO_TMDB[type][g]) mapped.add(ANI_TO_TMDB[type][g]);
          genreOf.set(id, [...mapped]);
        }
        if (!langOf.has(id)) langOf.set(id, 'anime');
        if (!votesOf.has(id)) votesOf.set(id, Math.round((m.popularity || 0) / 20));
        if (!related[id]) {
          const recs = [...new Set((m.recommendations?.nodes || []).map(n => animeMap[n.mediaRecommendation?.id]).filter(r => r && r !== id))];
          if (recs.length) related[id] = recs;
        }
      }
      if (!page.pageInfo.hasNextPage) break;
    }
    animeResults[`${type}|${opt}`] = metas;
    console.log(`anime ${type} ${opt}: ${metas.length}`);
  }

// ---- Personalised picks & watched list from Trakt + AniList ----
const TRAKT_KEY = process.env.TRAKT_CLIENT_ID;
const TRAKT_USER = process.env.TRAKT_USER;
const ANILIST_USER = process.env.ANILIST_USER;
const BOOST_LANGS = new Set(['ml', 'hi', 'ta', 'en', 'ja', 'ko']);

async function traktAll(path) {
  const headers = { 'trakt-api-version': '2', 'trakt-api-key': TRAKT_KEY, 'User-Agent': 'MaxMovieCatalog/1.0' };
  const items = [];
  for (let page = 1, pages = 1; page <= pages; page++) {
    let res;
    for (let i = 0; ; i++) {
      res = await fetch(`https://api.trakt.tv/users/${encodeURIComponent(TRAKT_USER)}/${path}?page=${page}&limit=100`, { headers }).catch(() => null);
      if (res?.ok) break;
      if (i > 4 || (res && res.status !== 429 && res.status < 500)) throw new Error(`Trakt ${res?.status} ${path}`);
      await new Promise(s => setTimeout(s, 1500 * (i + 1)));
    }
    pages = Number(res.headers.get('x-pagination-page-count')) || 1;
    items.push(...await res.json());
  }
  return items;
}

async function anilistUserEntries() {
  const query = `query($u:String){MediaListCollection(userName:$u,type:ANIME){lists{entries{mediaId status score(format:POINT_10)}}}}`;
  const r = await fetch('https://graphql.anilist.co', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { u: ANILIST_USER } }),
  });
  if (!r.ok) throw new Error(`AniList user ${r.status}`);
  const j = await r.json();
  return (j.data?.MediaListCollection?.lists || []).flatMap(l => l.entries || []);
}

async function buildPicksAndWatched(animeMap) {
  const watchedImdb = new Set();
  const watchedTmdb = new Set();
  const watchedSeedCandidates = new Set();
  const ratings = new Map();

  if (TRAKT_KEY && TRAKT_USER) {
    const [wMovies, wShows, rItems] = await Promise.all([
      traktAll('watched/movies'),
      traktAll('watched/shows'),
      traktAll('ratings'),
    ]);
    for (const [kind, list, field] of [['movie', wMovies, 'movie'], ['tv', wShows, 'show']]) {
      for (const x of list) {
        const ids = x[field]?.ids;
        if (ids?.imdb) watchedImdb.add(ids.imdb);
        if (ids?.tmdb) {
          const key = `${kind}:${ids.tmdb}`;
          watchedTmdb.add(key);
          watchedSeedCandidates.add(key);
        }
      }
    }
    for (const r of rItems) {
      if (r.type !== 'movie' && r.type !== 'show') continue;
      const kind = r.type === 'show' ? 'tv' : 'movie';
      const ids = r[r.type]?.ids;
      if (ids?.tmdb) ratings.set(`${kind}:${ids.tmdb}`, r.rating);
    }
  }

  if (ANILIST_USER) {
    const entries = await anilistUserEntries();
    const byMedia = new Map();
    for (const e of entries) {
      if (e.status === 'PLANNING') continue;
      const prev = byMedia.get(e.mediaId);
      if (!prev || e.score > prev.score || (prev.status === 'DROPPED' && e.status !== 'DROPPED')) byMedia.set(e.mediaId, e);
    }
    const resolved = [];
    await pool([...byMedia.values()], 15, async e => {
      const imdb = animeMap[e.mediaId];
      if (!imdb) return;
      watchedImdb.add(imdb);
      const found = await tmdb(`/find/${imdb}`, { external_source: 'imdb_id' }).catch(() => null);
      if (!found) return;
      for (const m of found.movie_results || []) watchedTmdb.add(`movie:${m.id}`);
      for (const t of found.tv_results || []) watchedTmdb.add(`tv:${t.id}`);
      const primary = found.tv_results?.[0] ? ['tv', found.tv_results[0].id] : found.movie_results?.[0] ? ['movie', found.movie_results[0].id] : null;
      if (primary) resolved.push({ key: `${primary[0]}:${primary[1]}`, status: e.status, score: e.score });
    });
    for (const { key, status, score } of resolved) {
      if (status === 'DROPPED') continue;
      watchedSeedCandidates.add(key);
      if (score > 0) ratings.set(key, Math.max(ratings.get(key) ?? 0, score));
    }
  }

  const seeds = [];
  const seedKeys = new Set(watchedSeedCandidates);
  for (const [k, r] of ratings) if (r >= 7) seedKeys.add(k);
  for (const key of seedKeys) {
    const rating = ratings.get(key);
    if (rating != null && rating < 7) continue;
    const [kind, id] = key.split(':');
    seeds.push({ kind, id, weight: rating != null ? rating - 5 : 1 });
  }
  console.log(`picks: ${seeds.length} seeds, ${watchedImdb.size} watched imdb ids`);

  const scores = new Map();
  await pool(seeds, 10, async ({ kind, id, weight }) => {
    const [rec, sim] = await Promise.all([
      tmdbRecs(kind, id),
      tmdb(`/${kind}/${id}/similar`, { page: 1 }).then(r => r.results || []).catch(() => []),
    ]);
    const fromSeed = new Map();
    for (const c of [...rec, ...sim]) {
      if (c.poster_path && !c.adult && !watchedTmdb.has(`${kind}:${c.id}`) && !fromSeed.has(c.id)) fromSeed.set(c.id, c);
    }
    for (const [cid, item] of fromSeed) {
      const k = `${kind}:${cid}`;
      const cur = scores.get(k);
      if (cur) cur.score += weight;
      else scores.set(k, { kind, item, score: weight });
    }
  });

  const ranked = [...scores.values()].map(c => ({
    ...c,
    score: c.score * (BOOST_LANGS.has(c.item.original_language) ? 1.2 : 1) * ((c.item.vote_count || 0) < 50 ? 0.5 : 1),
  })).sort((a, b) => b.score - a.score || (b.item.vote_count || 0) - (a.item.vote_count || 0));

  const picks = { movie: [], series: [] };
  const seenImdb = new Set();
  for (const kind of ['movie', 'tv']) {
    const type = kind === 'tv' ? 'series' : 'movie';
    const top = ranked.filter(c => c.kind === kind).slice(0, 140);
    const imdbIds = await Promise.all(top.map(c => imdbId(kind, c.item.id)));
    for (let i = 0; i < top.length && picks[type].length < PAGE; i++) {
      const id = imdbIds[i];
      if (!id || watchedImdb.has(id) || seenImdb.has(id)) continue;
      seenImdb.add(id);
      const meta = toMeta(top[i].item, type, id);
      tmdbToMeta.set(`${kind}:${top[i].item.id}`, meta);
      picks[type].push(meta);
    }
  }
  console.log(`picks output: movie=${picks.movie.length}, series=${picks.series.length}`);
  return { picks, watched: [...watchedImdb].sort() };
}

const { picks, watched } = await buildPicksAndWatched(animeMap);
await writeFile('docs/watched.json', JSON.stringify(watched));

// Build related.json (TMDB recommendations within our catalog + AniList recs) & titles.json
console.log(`related: fetching TMDB recs for ${tmdbToMeta.size} titles...`);
await pool([...tmdbToMeta.entries()], 25, async ([key, meta]) => {
  if (related[meta.id]?.length >= 6) return;
  const [kind, tid] = key.split(':');
  const recs = await tmdbRecs(kind, tid);
  const ids = [...new Set(recs.map(r => tmdbToMeta.get(`${kind}:${r.id}`)?.id).filter(r => r && r !== meta.id))].slice(0, 18);
  if (ids.length) related[meta.id] = ids;
});
const titles = {};
for (const list of [...Object.values(results), ...Object.values(animeResults), picks.movie, picks.series]) {
  for (const m of list) titles[m.id] ??= [m.type, m.name, m.poster, m.releaseInfo, m.imdbRating, genreOf.get(m.id) || [], langOf.get(m.id) || 'other', votesOf.get(m.id) || 0];
}
await writeFile('docs/genres.json', JSON.stringify(genreNames));
await writeFile('docs/related.json', JSON.stringify(related));
await writeFile('docs/titles.json', JSON.stringify(titles));

async function writePages(dir, metas, prefix = '') {
  for (let skip = 0; skip < Math.max(metas.length, 1); skip += PAGE) {
    const body = JSON.stringify({ metas: metas.slice(skip, skip + PAGE) });
    const file = prefix ? `${dir}/${prefix}${skip ? `&skip=${skip}` : ''}.json` : (skip ? `${dir}/skip=${skip}.json` : `${dir}.json`);
    await writeFile(file, body);
  }
}

await rm('docs/catalog', { recursive: true, force: true });
for (const type of Object.keys(TYPES)) {
  const dir = `docs/catalog/${type}/max-anime`;
  await mkdir(dir, { recursive: true });
  for (const opt of animeOptions) {
    const metas = animeResults[`${type}|${opt}`];
    await writePages(dir, metas, `genre=${opt}`);
    if (opt === 'Popular') await writePages(dir, metas);
  }
}
for (const type of Object.keys(TYPES)) {
  const dir = `docs/catalog/${type}/max-picks`;
  await mkdir(dir, { recursive: true });
  await writePages(dir, picks[type]);
}
const genreOptions = {}; // type -> "Language - Genre" options that have titles
for (const type of Object.keys(TYPES)) {
  const dir = `docs/catalog/${type}/max-genre`;
  await mkdir(dir, { recursive: true });
  genreOptions[type] = [];
  for (const lang of [ALL, ...genreLangs.map(([, [l]]) => l)])
    for (const [name] of genreIds[type]) {
      const metas = results[`${type}|${lang}|${GENRE_PREFIX}${name}`];
      if (!metas.length) continue;
      genreOptions[type].push(`${lang} - ${name}`);
      await writePages(dir, metas, `genre=${lang} - ${name}`);
    }
}
const options = [ALL, ...langNames].flatMap(l => sortNames.map(s => `${l} - ${s}`));
for (const type of Object.keys(TYPES)) {
  const dir = `docs/catalog/${type}/${ID}`;
  await mkdir(dir, { recursive: true });
  for (const opt of options) {
    const [lang, sort] = opt.split(' - ');
    const metas = results[`${type}|${lang}|${sort}`];
    await writePages(dir, metas, `genre=${opt}`);
    if (lang === ALL && sort === 'Popular') await writePages(dir, metas);
  }
}

const manifest = {
  id: 'community.free.world-cinema',
  version: '3.3.0',
  name: "Max's Movie Catalog",
  logo: 'https://maxcodl.github.io/streaming-catalogue/logo.png',
  description: 'Malayalam, Hindi, Tamil, English, Japanese and Korean movies and series, plus anime. Filter by Popular, New, Iconic, decade or genre. Lists only; streams come from your other add-ons.',
  resources: ['catalog'],
  types: ['movie', 'series'],
  catalogs: Object.keys(TYPES).flatMap(type => [
    { type, id: ID, name: "Max's Catalog", extra: [{ name: 'genre', options, isRequired: false }, { name: 'skip', isRequired: false }] },
    { type, id: 'max-genre', name: "Max's Genres", extra: [{ name: 'genre', options: genreOptions[type], isRequired: true }, { name: 'skip', isRequired: false }] },
    { type, id: 'max-anime', name: "Max's Anime", extra: [{ name: 'genre', options: animeOptions, isRequired: false }, { name: 'skip', isRequired: false }] },
    { type, id: 'max-picks', name: "Max's Picks", extra: [{ name: 'skip', isRequired: false }] },
  ]),
};
await writeFile('docs/manifest.json', JSON.stringify(manifest, null, 2));
await writeFile('docs/.nojekyll', '');
