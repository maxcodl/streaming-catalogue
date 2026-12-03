# Max's Movie Catalog: state and next steps

Repo: https://github.com/maxcodl/streaming-catalogue (local: `D:\Git forks\stremio-catalog`)
Live page: https://maxcodl.github.io/streaming-catalogue/
Add-on link (Stremio / Nuvio): https://maxcodl.github.io/streaming-catalogue/manifest.json

## How it works
- `build.mjs` (Node 22+, no dependencies) fetches lists from TMDB and AniList and writes static JSON into `docs/`.
- `.github/workflows/refresh.yml` runs it daily (03:00 UTC), on every push to `main`, and by hand.
  It commits `docs/` (keeps the repo active so GitHub never pauses the schedule) and deploys `docs/` to GitHub Pages.
- Secret `TMDB_KEY` is set in the repo (Settings > Secrets > Actions). Locally it lives in `.env` (git-ignored). Never commit it.
- Pages source is "GitHub Actions". Do not switch it to "Deploy from a branch".
- Commit as `maxcodl <maxwantstohangout@gmail.com>`. Before pushing, always `git pull --no-rebase` first, because the bot commits `docs/` daily.

## Add-on layout (manifest v3.1.0)
- Catalogs per type (`movie`, `series`):
  - `max` = "Max's Catalog". Stremio "genre" filter = `<Language> - <List>`, e.g. `Malayalam - 1990s`.
    Languages: All, Malayalam, Hindi, Tamil, English, Japanese (live action), Korean, Anime.
    Lists: Popular, New, Iconic, 2020s ... 1950s. No filter = `All - Popular`.
  - `max-anime` = "Max's Anime". Filter = Popular, a single AniList genre, or a combo like `Fantasy + Slice of Life`.
- Files: `docs/catalog/<type>/<id>/genre=<option>[&skip=N].json`, 100 titles per file (Stremio pages by skip=100, 200...).
  Default (no filter) = `docs/catalog/<type>/<id>.json` and `<id>/skip=N.json`.
- `max-genre` = "Max's Genres". Filter = `<Language> - <Genre>` using TMDB's genre names (" & " becomes " + "), 5 pages sorted by popularity, only lists with titles. Required filter.
- No in-app search: Stremio sends `search=<text>`, which a static host cannot answer (needs a live server, e.g. a Cloudflare Worker).
- `docs/anime-map.json` = AniList id -> IMDb id (from Fribb/anime-lists). All ids in the add-on are IMDb `tt` ids, so streams from other add-ons work.
- `docs/logo.png` = add-on icon.

## Web page (`docs/index.html`, one file, no build step)
- Netflix-style: hero banner, sticky filter chips (language, Movies/Series, list), endless poster grid, Nunito font.
- Anime tab has multi-select genre chips that query AniList live (genre_in = all chosen genres) and map ids via `anime-map.json`.
- Title page `#/<type>/<tt id>`: Cinemeta details, trailer, Watch buttons:
  `stremio:///detail/<type>/<id>`, `nuvio://meta?type=<type>&id=<id>`, `https://web.stremio.com/#/detail/<type>/<id>`.
- Search box (nav) and genre chips for movies/series filter `titles.json` in the browser (entry = type, name, poster, year, rating, genre ids, language key; ids -> names in `genres.json`). Hash: `#search/<q>`, `#<lang>/<type>/<sort>/<genre,genre>`.
- Anime genre chips include AniList tags (Isekai, Reincarnation, School, Magic, Iyashikei) sent as `tag_in`; the build throws if a tag name is not in AniList's tag list.
- Install links: `stremio://<host>/manifest.json`, `nuvio://<host>/manifest.json`.
- Motion uses transform/opacity only; keep it that way (smoothness on phones).

## Step 1: verify the last push (anime genres), not yet checked
1. GitHub > Actions: latest "Refresh lists" run for commit `5a1f11b` must be green. The AniList part takes about 10 minutes (2.1 s pause per request to stay under AniList's rate limit).
2. Open these; each must list titles:
   - `.../catalog/series/max-anime/genre=Fantasy%20+%20Slice%20of%20Life.json` (expect Violet Evergarden, Dragon Maid)
   - `.../catalog/movie/max-anime/genre=Romance.json`
   - `.../anime-map.json`
3. On the web page: Anime tab > tap Fantasy and Slice of Life > grid fills. Then test at phone width (about 400 px): 3 posters per row, no sideways scrolling.
4. If the run fails on AniList (429 or 5xx), raise the pause in `anilist()` or lower pages from 4 to 2.
5. In Stremio: uninstall and reinstall the add-on, then Discover > Series > "Max's Anime" > pick a genre.

## Step 2: "Max's Picks" recommendation engine (not started)
Do NOT copy the Netflix GenRec paper (arXiv 2608.10257): it needs Netflix data, a large LLM and GPUs, and has no code.
Build a simple item-to-item recommender in `build.mjs`:
1. Inputs (ask the owner): Trakt username (profile public), Trakt Client ID (trakt.tv > Settings > Your API Apps; redirect `urn:ietf:wg:oauth:2.0:oob`), AniList username.
   Store as repo secrets `TRAKT_CLIENT_ID`, `TRAKT_USER`, `ANILIST_USER` and add them to the workflow `env`. Add them to local `.env` too.
2. Watched + ratings:
   - Trakt: `GET https://api.trakt.tv/users/<user>/watched/movies`, `/watched/shows`, `/ratings` with headers
     `trakt-api-version: 2`, `trakt-api-key: <client id>`. Items carry `ids.imdb` and `ids.tmdb`.
   - AniList: GraphQL `MediaListCollection(userName:$u, type:ANIME)` > entries with `mediaId`, `score`, `status`.
     Map to IMDb with `anime-map.json`, and get TMDB ids via TMDB `/find/<imdb>?external_source=imdb_id`.
3. Scoring: for each liked title (rating >= 7, or watched with no rating = weight 1; weight = rating - 5),
   fetch TMDB `/movie|tv/<id>/recommendations` (page 1) and `/similar`. Candidate score = sum of weights of liked titles
   that recommend it, times a 1.2 boost if its original language is one of ml/hi/ta/en/ja/ko,
   times 0.5 if fewer than 50 votes. Drop anything already watched. Keep the top 200, split into movie and series.
4. Output: new catalog id `max-picks` per type, name "Max's Picks", files written like the others (100 per file). Bump the manifest version.
5. Web page: add a "For you" chip (or tab) that reads `catalog/<type>/max-picks.json`.
6. Note to the owner: the picks list is public like the rest of the site (titles only).

## Step 3: watched ticks (optional, owner chose "show a tick")
- Simplest: during the build, write `docs/watched.json` (IMDb ids from Trakt + AniList).
  The web page loads it and adds a tick badge on matching posters.
- Stremio already ticks watched titles via its own Trakt sync (Settings > Trakt). Nothing needed in the add-on.
- Live per-user login (Stremio/Nuvio personal add-on link) would need a free Cloudflare Worker. Skip unless the owner asks.

## Rules
- Free hosting only (GitHub Pages + Actions). No servers.
- Lists only. The add-on serves no streams.
- No secrets in the repo. Test with `node build.mjs` locally (reads `.env`) before pushing. A full build takes 10 to 20 minutes.
