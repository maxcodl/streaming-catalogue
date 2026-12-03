# Max's Movie Catalog: state and next steps

Repo: https://github.com/maxcodl/streaming-catalogue (local: `D:\Git forks\stremio-catalog`)
Live page: https://maxcodl.github.io/streaming-catalogue/
Add-on link (Stremio / Nuvio): https://maxcodl.github.io/streaming-catalogue/manifest.json

## How it works
- `build.mjs` (Node 22+, no dependencies) fetches lists from TMDB, AniList, and Trakt and writes static JSON into `docs/`.
- `.github/workflows/refresh.yml` runs it daily (03:00 UTC), on every push to `main`, and by hand.
  It commits `docs/` (keeps the repo active so GitHub never pauses the schedule) and deploys `docs/` to GitHub Pages.
- Repo secrets: `TMDB_KEY`, `TRAKT_CLIENT_ID`, `TRAKT_USER`, `ANILIST_USER`. Locally they live in `.env` (git-ignored). Never commit secrets.
- Pages source is "GitHub Actions". Do not switch it to "Deploy from a branch".
- Commit as `maxcodl <maxwantstohangout@gmail.com>`. Before pushing, always `git pull --no-rebase` first, because the bot commits `docs/` daily.

## Add-on layout (manifest v3.3.0)
- Catalogs per type (`movie`, `series`):
  - `max` = "Max's Catalog". Stremio "genre" filter = `<Language> - <List>`, e.g. `Malayalam - 1990s`.
    Languages: All, Malayalam, Hindi, Tamil, English, Japanese (live action), Korean, Anime.
    Lists: Popular, Top Rated, New, Iconic, 2020s ... 1950s. No filter = `All - Popular`.
  - `max-genre` = "Max's Genres". Filter = `<Language> - <Genre>` using TMDB's genre names (`" & "` becomes `" + "`), 5 pages sorted by popularity, only lists with titles. Required filter.
  - `max-anime` = "Max's Anime". Filter = Popular, AniList genres, AniList tags (`Isekai`, `Reincarnation`, `School`, `Magic`, `Iyashikei` via `tag_in`), or combos like `Fantasy + Slice of Life` / `Isekai + Comedy + Slice of Life`.
  - `max-picks` = "Max's Picks". Personalized recommendations from Trakt + AniList history (up to 100 movies + 100 series).
- Files: `docs/catalog/<type>/<id>/genre=<option>[&skip=N].json`, 100 titles per file (Stremio pages by `skip=100, 200...`).
  Default (no filter) = `docs/catalog/<type>/<id>.json` and `<id>/skip=N.json`.
- No in-app Stremio search: Stremio sends `search=<text>`, which a static host cannot answer (needs a live server, e.g. a Cloudflare Worker).
- `docs/anime-map.json` = AniList id -> IMDb id (from Fribb/anime-lists). All ids in the add-on are IMDb `tt` ids, so streams from other add-ons work.
- `docs/watched.json` = sorted array of watched IMDb ids (Trakt + AniList, excluding `PLANNING`) for poster tick badges.
- `docs/related.json` = TMDB/AniList recommendation graph for "More like this" on title pages.
- `docs/titles.json` + `docs/genres.json` = searchable/filterable title index (`[type, name, poster, year, rating, genreIds, lang, votes]`) + genre id -> name map (`25` TMDB genres; AniList genres mapped via `ANI_TO_TMDB` + `'anime'` lang).
- `docs/logo.png` = add-on icon.

## Web page (`docs/index.html`, one file, no build step)
- **Visual design**: Sleek dark glassmorphic streaming UI (`Plus Jakarta Sans`), edge-to-edge translucent top bar (`#nav`, frosted on scroll), cinematic hero with compact action bar (`Watch in Stremio`, `Nuvio`, `Web`, plus circular Watched / Watchlist / Details buttons), and borderless sticky filter strip (underline collection tabs, `Movies/Series` + sort controls, collapsible `Genres` toggle).
- **Collections & My Library**: `All`, `For you` (`max-picks`), `My Library` (`#library/<type>/<all|watched|watchlist|rated>`), individual languages, and `Anime`.
- **Search & Multi-genre filtering**:
  - Nav search (`#search/<q>`, `/` shortcut, clear button) uses client-side `fuzzySearch` across `titles.json` (punctuation/diacritic stripping, squashed matching e.g. `cid moosa` -> *C.I.D. Moosa*, multi-word prefix/token matching, bounded edit-distance typo tolerance, and vote tie-breaking).
  - Movie/series multi-genre chips filter `titles.json` locally (`#<lang>/<type>/<sort>/<genre,genre>`). **Top Rated** prioritizes titles meeting minimum vote thresholds (`25`/`5` for `ml/hi/ta`, `200`/`100` for others).
  - Anime tab multi-select genre/tag chips query AniList live (`genre_in` + `tag_in`) and map ids via `anime-map.json`; the build throws if a tag name is not in AniList's tag list.
- **Title page `#/<type>/<tt id>`**: Cinemeta details, trailer, user 1–10 rating picker, Watch buttons (`stremio:///detail/...`, `nuvio://meta?...`, `https://web.stremio.com/#/detail/...`), Watched/Watchlist toggles, and **More like this** (uses `related.json` + `titles.json`, falling back to live AniList recommendations and Cinemeta genre catalogs).
- **Account & Trackers modal** (`localStorage` + JSON export/import):
  - Display-name sign-in + JSON backup export/import.
  - **Trakt.tv**: PKCE OAuth (`auth.trakt.tv`, no `client_secret`) + public username sync + two-way sync for watched, watchlist, and 1–10 ratings. *(Requires registering `https://maxcodl.github.io/streaming-catalogue/` in the Trakt app's Redirect URIs & CORS Origins for OAuth.)*
  - **AniList**: Implicit Grant OAuth + username sync + two-way status/score updates.
  - **SIMKL**: PKCE OAuth + full library sync.
  - **Letterboxd**: Client-side `watched.csv` / `ratings.csv` import matched against `titles.json`.
  - **MyAnimeList (MAL)**: Not supported in browser-only mode (blocks CORS; needs a Worker proxy).
- **Mobile (`<= 760px`)**: Floating bottom glass dock (`Explore`, `For you`, `Library`, `Account`), 3-column poster grid, `@media (hover: hover)` hover guards, `overscroll-behavior: contain` on overlays, and `transform`/`opacity`-only motion.
- Install links: `stremio://<host>/manifest.json`, `nuvio://<host>/manifest.json`.

## Step 1: verify anime genres — DONE
- Verified GitHub Actions run (`5a1f11b`), live JSON endpoints, mobile 400 px layout (3 posters/row, no horizontal scroll), and Stremio Discover > Movie/Series > "Max's Anime".

## Step 2: "Max's Picks", Top Rated, Related titles, Genre/Search & UI Redesign — DONE (manual Stremio phone check pending)
- Implemented and deployed: `max-picks`, `Top Rated` (with vote thresholds in `build.mjs` and `localList()`), `related.json`, `max-genre`, anime tags, `titles.json` (zero `null` genres/languages), fuzzy search, glassmorphic UI redesign, and Account/Tracker modal (`3abe2f8` → `efc4ab0` → `3af43c6` / `ade7cf8`).
- Remaining manual check: reinstall `https://maxcodl.github.io/streaming-catalogue/manifest.json` (`v3.3.0`) in the Stremio phone app and verify **Max's Genres** and **Max's Picks** appear and page past 100.
- Note: `max-picks` and `watched.json` are public like the rest of the site (titles/ids only).

## Step 3: watched ticks — DONE
- `build.mjs` writes `docs/watched.json` (IMDb ids from Trakt + AniList, excluding AniList `PLANNING`).
- `docs/index.html` loads `watched.json`, merges it with the signed-in user's synced trackers, and renders tick/watchlist badges on matching posters.

## Step 4: Custom filters (editable lists replacing or extending hardcoded tabs) — NEXT
Goal: let the owner define custom filters in one place so they appear in Stremio/Nuvio AND on the web page instead of (or alongside) the default language/decade lists.

### 4A. Repo config (`filters.json`) — works in BOTH Stremio/Nuvio and the web page
1. Create a `filters.json` file at repo root defining:
   - `mode`: `"replace"` (show only custom filters) or `"extend"` (keep defaults + custom filters).
   - `lists`: array of custom filter entries, e.g.:
     - **TMDB discover filter**: `{ id, name, type: "movie"|"series", source: "tmdb", pages: 5, query: { with_original_language: "ml", with_genres: "53", "primary_release_date.gte": "2010-01-01", sort_by: "vote_average.desc", "vote_count.gte": 25 } }`
     - **AniList filter**: `{ id, name, type: "movie"|"series", source: "anilist", genres: ["Psychological", "Thriller"], tags: ["Seinen"], sort: "SCORE_DESC", minYear: 2010, pages: 3 }`
     - **Trakt custom/smart list**: `{ id, name, type: "movie"|"series", source: "trakt", user: "maxcodl", slug: "my-watchlist-or-list" }` (fetches `GET https://api.trakt.tv/users/<user>/lists/<slug>/items`).
2. Update `build.mjs` to read `filters.json`, fetch each custom filter, write `docs/catalog/<type>/max-custom/genre=<name>.json` (or feed into `max` options if `mode === "replace"`), bump manifest version, and copy/write `docs/filters.json`.
3. Update `docs/index.html` to read `filters.json` at startup so the filter tabs/chips dynamically reflect the custom filters without editing HTML/JS each time.
4. Optional convenience: trigger a rebuild anytime from GitHub > Actions > **Refresh lists** > **Run workflow** (or edit `filters.json` directly on GitHub's web UI, which auto-runs on push to `main`).

### 4B. Optional instant browser-only custom filters (no rebuild)
- **Anime & `titles.json` / Cinemeta**: `docs/index.html` can add a "+ Custom filter" modal saved in `localStorage` that queries AniList (genres, tags, year range, min score, format) or filters `titles.json` (languages, genres, year range, min rating) directly with no API key.
- **Instant TMDB custom filters in browser** would require a tiny free Cloudflare Worker proxy holding `TMDB_KEY` (skip unless needed, since `filters.json` on GitHub Actions is 100% static and zero-server).

## Step 5: Better recommendation engine — NEXT
Goal: upgrade `buildPicksAndWatched()` in `build.mjs` from simple summed TMDB recommendation weights to a much sharper, less mainstream-biased, self-tuned recommender (still 100% free in Node + GitHub Actions, no GPUs).

1. **Engagement & recency weighting (instead of flat weight `1` for every unrated show)**:
   - Use Trakt `last_watched_at` with time decay: `decay = Math.max(0.35, Math.pow(0.5, daysAgo / 365))` (1-year half-life so current taste matters more than 4-year-old watches).
   - Weight by completion & rewatches:
     - Trakt `plays` (movies) or episode completion ratio (shows) and AniList `repeat` count boost titles you rewatched/finished (`1.3x`–`1.8x`).
     - Titles barely started (e.g. 1 episode of a 24-ep show, not rated) get downweighted (`0.3x`).
2. **Negative signals (actively penalize dislikes & drops)**:
   - Currently `rating < 7` and `DROPPED` are only ignored as positive seeds.
   - Fetch `/recommendations` + `/similar` for titles rated `<= 5` or `DROPPED`, and **subtract** weight (e.g. `-1.5` to `-3`) from matching candidates so styles/franchises you disliked sink.
3. **Learned taste profile (genres, keywords, languages, eras)**:
   - Fetch TMDB `/movie|tv/<id>?append_to_response=keywords` (and genres) for the top ~80 liked seeds.
   - Build a weighted taste vector across TMDB genres, keywords (e.g. `time travel`, `psychological`, `noir`, `slow burn`), original languages, and release decades — replacing the hardcoded `1.2x` language boost with affinities learned from your actual ratings & completions.
   - Blend collaborative score with profile similarity: `finalScore = collabScore * (1 + 0.5 * profileMatch)`.
4. **Popularity damping + diversity (stop blockbusters & sequels from crowding the top)**:
   - Divide by `Math.pow(Math.max(candidate.popularity || 1, 1), 0.25)` (or `Math.log10(popularity + 10)`) so hidden gems recommended by multiple liked titles beat generic mainstream hits.
   - Add **MMR / diversity re-ranking**: limit titles per TMDB collection/franchise (`belongs_to_collection`) or consecutive anime/same-genre picks so the top 100 stays varied.
5. **Watchlist / Planning integration + "Why this was picked"**:
   - Pull Trakt Watchlist and AniList `PLANNING` entries (`83` anime): either give a `1.2x` nudge to watchlist items that also score well in recommendations, or expose a separate **"From your watchlist"** shelf.
   - Prepend a short reason to each pick's description (e.g. `"Picked because you liked Ling Cage & Mushoku Tensei — "` or store `reason` for the web UI).
6. **Optional free-tier LLM final re-ranker (no GPUs)**:
   - Send a compact JSON of your top ~40 recent/highest-rated titles + the top 150 scored candidates from steps 1–4 to a free LLM API (e.g. Gemini API free tier via `GEMINI_API_KEY` secret) to re-order the top 100 and write crisp 1-line reasons — keeping the deterministic scorer as the candidate generator so it can never invent titles or recommend already-watched ones.

## Hosting options (when ready to go beyond static GitHub Pages)
- **Current (GitHub Pages + GitHub Actions)**: Free, works great for static JSON catalogs (`979` files, `~49 MiB`) and browser-only OAuth (Trakt PKCE, AniList Implicit, SIMKL PKCE, Letterboxd CSV). Limitation: soft 100 GB/month bandwidth, no cross-device user database, no server-side MAL OAuth proxy (MAL blocks browser CORS), and no dynamic per-user Stremio manifests or live Stremio in-app search.
- **Recommended upgrade — Cloudflare Pages + Pages Functions (Workers) + D1 (SQLite)**:
  - Free tier: **unlimited static bandwidth**, up to **20,000 files** (<= 25 MiB each), **100,000 Worker requests/day**, **D1 SQLite** (5 GB storage, 5M row reads/day).
  - Keep `node build.mjs` running daily on **GitHub Actions** (since Cloudflare Pages builds time out at 20 min while our full build takes ~26–27 min) and deploy `docs/` to Cloudflare Pages via `wrangler pages deploy`.
  - Enables cross-device user login, server-side MAL OAuth + refresh tokens in D1, dynamic per-user Stremio/Nuvio manifests (`/u/<id>/manifest.json`), in-app Stremio `search=<text>`, and live TMDB custom filter queries without exposing `TMDB_KEY`.
- **Alternative — Vercel + Supabase** (good if moving to a React/Next.js app, 100 GB/month free Hobby bandwidth, non-commercial only) or **GitHub Pages + standalone Cloudflare Worker** (keep static site on GitHub Pages and call the Worker only for `/api/*` auth/sync and `/u/<id>/manifest.json`).

## Rules
- Free hosting only (GitHub Pages + Actions, or Cloudflare Pages/Workers free tier if upgraded). No paid servers.
- Lists only. The add-on serves no streams.
- No secrets in the repo. Test with `node build.mjs` locally (reads `.env`) before pushing. A full build takes ~26–27 minutes.
