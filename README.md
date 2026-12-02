# Max's Movie Catalog

Stremio / Nuvio catalog add-on. Popular and new Malayalam, Hindi, Tamil, English, Japanese and Korean movies, plus Korean and Japanese series. Refreshed daily from TMDB. Free on GitHub Pages.

Lists only. It does not play anything; streams come from the other add-ons you have installed.

## Setup (one time)
1. Get a free TMDB key: themoviedb.org > Settings > API.
2. Make a public GitHub repo and upload this folder.
3. Repo > Settings > Secrets and variables > Actions > New secret: name `TMDB_KEY`, value your key.
4. Repo > Settings > Pages > Source: GitHub Actions.
5. Repo > Actions > Refresh lists > Run workflow. Wait for it to finish.
6. Add-on link: `https://<your-username>.github.io/<repo-name>/manifest.json`
   - Stremio: paste it in the add-on search box and install.
   - Nuvio: Settings > Add-ons > add the link.

Change languages or list sizes at the top of `build.mjs`.
