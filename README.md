# 🎬 ReelPick

**Stop scrolling, start watching.**

ReelPick is a tiny, free, open-source web app for people who spend longer
choosing a film than watching one. Tell it a few films you love, set tonight's
mood and how much time you have, and it ranks what to watch next — with a
plain-English reason on every pick.

**Live app:** https://sujxy.github.io/reelpick/

No account. No API key. No tracking. Your taste profile and watchlist live in
your browser's local storage and never leave your device.

## How it works

1. **Set up your taste** — a splash + taste-setup flow (genres, moods,
   runtime, vibe) seeds the recommender before your first swipe.
2. **Swipe to discover** — every film is a dating-style profile card: artwork,
   a playful generated bio, cast/director chips, IMDb rating *and* a predicted
   personal rating ("For you ★4.4"). Swipe right to watchlist, left to pass,
   ♥ if you loved it, ↑ if you've seen it and want to rate it. Each gesture is
   a labelled training signal, and the deck re-ranks every 5 swipes.
3. **Set the mood** — cozy, mind-bending, adrenaline, date night, scare me…
   plus a time budget ("under 2 hours").
4. **Get ranked picks** — Top picks, *Because you loved X*, Hidden gems and
   Wild cards, each with a match % and a reason.
5. **Save & decide** — build a watchlist, then hit **🎲 Pick one for tonight**
   for a weighted-random choice so the decision is finally made.
6. **Rate what you watched** — your stars sharpen future picks.

Also: live search across the full catalogue, genre/era/rating filters,
trailers, IMDb & Letterboxd links, export/import of your data as JSON, and
share links that drop your watchlist into a friend's ReelPick.

## The recommendation algorithm

All of it runs client-side in [`js/recommender.js`](js/recommender.js) —
pure functions, unit-tested, no ML library:

- **Content-based filtering.** Each film becomes a sparse feature vector
  (genres ×3, director ×4, cast, country, decade, synopsis keywords).
  Your taste profile is the weighted centroid of films you loved (1.0),
  watchlisted (0.55) and rated (stars → weight), minus films you passed
  on (−0.85). Cosine similarity to that profile is the core signal.
- **Quality prior.** A Bayesian-shrunk rating, so an obscure 9.2 doesn't
  beat a beloved 8.6. Popularity stands in for vote volume.
- **Session intent.** Tonight's mood and runtime budget boost/penalise.
- **Novelty bonus.** High quality + low popularity = hidden gem, so the
  list isn't only the obvious hits.
- **MMR re-ranking.** Maximal Marginal Relevance (λ = 0.74) keeps the final
  list diverse instead of twelve near-identical films.
- **Explainability.** Every card says *why*: "Because you loved Parasite",
  "A hidden gem — highly rated, underseen", "Only 94 minutes".
- **Active-learning deck.** The swipe queue is not just the ranked list:
  mostly exploitation (best predicted personal rating), deliberately mixed
  with exploration cards (films whose verdict teaches the model the most),
  hidden gems and wild cards — each labelled with its slot. Signal strengths
  are deliberate: pass −0.85, watchlist +0.55, loved +1.0, star rating
  −1.1…+1.1. A taste-confidence meter shows how well the model knows you.

Cold start (no taste profile yet) leans on quality + mood + novelty, so the
first screen is already useful.

## Architecture — deliberately boring

```
index.html          page shell (For you / Explore / Watchlist)
styles.css          hand-written CSS, dark, poster-first
js/app.js           UI, state (localStorage), catalogue fetching
js/recommender.js   the algorithm (browser + Node, tested)
data/seed.js        106-film starter catalogue (generated, see below)
scripts/build-seed.mjs  regenerates data/seed.js
tests/              node --test, zero dependencies
sw.js               service worker: app shell works offline
.github/workflows/pages.yml   deploy to GitHub Pages on every push
```

- **Vanilla HTML/CSS/JS. No framework, no build step, no dependencies.**
  The repo *is* the deployable site, which is exactly what GitHub Pages wants.
- **Film data:** [Cinemeta](https://v3-cinemeta.strem.io/manifest.json),
  Stremio's official open addon endpoint — free, no API key, CORS-enabled,
  so a static page can call it directly. Posters, ratings, cast, trailers.
- **Offline-first:** the bundled seed catalogue renders instantly; live
  catalogue results are cached for 12 hours; if the network/API is down the
  app still recommends from the seed + cache.
- **Your data is yours:** export/import JSON, share via URL hash, one-click
  reset. Nothing is sent to a server because there is no server.

### Why not TMDB?

TMDB's API is excellent and free, but it needs a personal API key, and a key
embedded in a public static site is a key anyone can steal. Cinemeta needs
no key at all, which keeps ReelPick zero-setup for anyone who forks it.
If Cinemeta ever disappears, swapping the data source means changing one
`fetchCatalog`/`slim` pair in `js/app.js` — the recommender doesn't care
where films come from.

## Run it locally

```sh
git clone https://github.com/sujxy/reelpick.git
cd reelpick
python3 -m http.server 8000   # or: npx serve .
# open http://localhost:8000
```

Run the algorithm tests:

```sh
npm test
```

Regenerate the starter catalogue (edit the curated list in the script first):

```sh
node scripts/build-seed.mjs
```

## Deploy your own

Fork this repo, then in your fork: **Settings → Pages → Build and deployment
→ Source: GitHub Actions**. The included workflow
([`.github/workflows/pages.yml`](.github/workflows/pages.yml)) deploys on
every push to `main`. That's it — free hosting, HTTPS, custom domain if you
want one.

## Ideas / roadmap

- [ ] "Watch with someone" mode: blend two taste profiles (date-night compromise engine)
- [ ] Import a Letterboxd export CSV to bootstrap your profile instantly
- [ ] Where-to-watch links per country
- [ ] Swipe deck mode for training taste faster
- [ ] Optional TMDB key in settings for richer metadata

## License

[MIT](LICENSE). Film metadata and posters belong to their respective owners
and are served by Cinemeta/Stremio; ReelPick is not affiliated with Stremio,
IMDb, or Letterboxd.
