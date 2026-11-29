# X-Alps Visualization

## Branches and releases

- `dev` is the default branch; `main` is production and deploys to GitHub Pages
  on every push. Branch feature work from `dev` and open PRs into `dev`.
  Releases are a `dev` → `main` PR. Never commit or push straight to `main`.
- Commit, push and open PRs only when the user asks.
- When the user asks for a release, do all of it:
  1. Open a `dev` → `main` PR listing the PRs going live, and merge it with a
     merge commit, without deleting `dev`.
  2. Wait for the "Deploy to GitHub Pages" workflow run to finish, then check
     the live site (new code served, data loads, playback and camera work).
  3. Sync the release merge commit back with a `main` → `dev` PR, merged
     without deleting `main` (so no `--delete-branch`), then pull `dev`
     locally. This keeps the next release PR showing only new work.
- Everything in `public/` goes live on release, so don't put local-only tools
  or secrets there.

## Project notes

- Look and behaviour settings live in `src/config.js`; all UI text lives in
  `src/strings.js` (panel labels in `PANEL_COPY`, dev-only).
- The Appearance panel and `window.__viz` only exist on the dev server
  (`import.meta.env.DEV`). Keep it that way.
- `data/` source files (DEM, GPS CSVs) are gitignored; `public/data/` is the
  committed output of `scripts/prep_data.py`.
