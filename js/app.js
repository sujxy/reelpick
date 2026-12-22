// ReelPick UI. Vanilla JS, no build step, no dependencies.
// Data: Cinemeta (Stremio's official open addon) — free, no API key.
// State: localStorage only. Nothing about you leaves the browser.
"use strict";

const API = "https://v3-cinemeta.strem.io";
const LS_STATE = "reelpick.v1";
const LS_POOL = "reelpick.pool.v1";
const R = window.Recommender;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* ---------------- state ---------------- */
const blankState = () => ({
  liked: {}, watchlist: {}, passed: {}, watched: {}, ratings: {},
  mood: "any", maxRuntime: 0, onboarded: false,
  prefGenres: [], prefVibes: [],
});
let state = loadState();
function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_STATE));
    return raw ? { ...blankState(), ...raw } : blankState();
  } catch { return blankState(); }
}
function saveState() {
  try { localStorage.setItem(LS_STATE, JSON.stringify(state)); } catch { /* full/blocked */ }
  updateWatchlistBadge();
}
const inMap = (map, id) => Object.prototype.hasOwnProperty.call(state[map], id);

/* ---------------- movie pool ---------------- */
const pool = new Map(); // id -> movie
function addToPool(movie) {
  if (!movie || !movie.id || !movie.title) return false;
  const prev = pool.get(movie.id);
  // Prefer the richer record (seed/detail over bare search hits).
  const richness = (m) => (m.description ? 2 : 0) + (m.genres?.length ? 1 : 0) +
    (m.director?.length ? 1 : 0) + (m.rating ? 1 : 0);
  if (!prev || richness(movie) >= richness(prev)) {
    pool.set(movie.id, { ...prev, ...movie });
    return true;
  }
  return false;
}
(window.SEED_MOVIES || []).forEach(addToPool);
try {
  const cached = JSON.parse(localStorage.getItem(LS_POOL));
  if (cached && Date.now() - cached.ts < 12 * 3600 * 1000) {
    cached.movies.forEach(addToPool);
  }
} catch { /* ignore */ }

function slim(m) {
  return {
    id: m.imdb_id || m.id,
    title: m.name,
    year: parseInt(m.year || m.releaseInfo, 10) || null,
    released: m.released || null,
    rating: parseFloat(m.imdbRating) || null,
    runtime: parseInt(m.runtime, 10) || null,
    genres: m.genres || m.genre || [],
    director: m.director || [],
    cast: (m.cast || []).slice(0, 4),
    country: m.country || "",
    description: m.description || "",
    poster: (m.poster || "").replace("/poster/small/", "/poster/medium/"),
    background: m.background || "",
    popularity: m.popularities?.moviedb ?? m.popularity ?? 0,
    trailer: m.trailers?.[0]?.source || null,
    awards: m.awards || "",
  };
}

const TODAY = new Date();
function isRecommendable(m) {
  if (!m.poster || !m.description || !m.genres?.length) return false;
  if (m.genres.includes("Adult")) return false;
  if (m.released && new Date(m.released) > TODAY) return false;
  if (m.year && m.year > TODAY.getFullYear()) return false;
  if (m.rating && m.rating < 5.8) return false;
  if (m.runtime && (m.runtime < 40 || m.runtime > 270)) return false;
  return true;
}

async function fetchCatalog(path) {
  const res = await fetch(`${API}/catalog/movie/${path}.json`);
  if (!res.ok) throw new Error(`catalog ${path}: ${res.status}`);
  const data = await res.json();
  let added = 0;
  (data.metas || []).forEach((m) => { if (addToPool(slim(m))) added++; });
  return added;
}

function cachePool() {
  try {
    const movies = [...pool.values()].filter(isRecommendable).slice(0, 450);
    localStorage.setItem(LS_POOL, JSON.stringify({ ts: Date.now(), movies }));
  } catch { /* ignore */ }
}

let poolStatus = "";
async function refreshPool() {
  const jobs = [
    "top/skip=0", "top/skip=50", "imdbRating/skip=0", "imdbRating/skip=50",
  ];
  const moodGenres = Object.keys(R.MOODS[state.mood]?.genres || {}).slice(0, 2);
  moodGenres.forEach((g) => jobs.push(`top/genre=${encodeURIComponent(g)}&skip=0`));
  const results = await Promise.allSettled(jobs.map(fetchCatalog));
  const ok = results.filter((r) => r.status === "fulfilled").length;
  poolStatus = ok
    ? `${[...pool.values()].filter(isRecommendable).length} films in the pool · live catalogue updated`
    : "Offline mode — recommending from the built-in starter catalogue";
  cachePool();
  if (sessionSwipes === 0 && deckQueue.length) {
    const keep = deckQueue[0];
    buildDeckQueue();
    deckQueue = [keep, ...deckQueue.filter((d) => d.movie.id !== keep.movie.id)];
  }
  renderAll();
}

/* ---------------- taste profile & scoring ---------------- */
function profileEntries() {
  const weights = new Map();
  const bump = (id, w) => weights.set(id, (weights.get(id) || 0) + w);
  Object.keys(state.liked).forEach((id) => bump(id, 1));
  Object.keys(state.watchlist).forEach((id) => bump(id, 0.55));
  Object.entries(state.ratings).forEach(([id, stars]) => bump(id, (stars - 3) * 0.55));
  Object.keys(state.watched).forEach((id) => { if (!state.ratings[id]) bump(id, 0.15); });
  Object.keys(state.passed).forEach((id) => bump(id, -0.85));
  const entries = [];
  for (const [id, w] of weights) {
    const movie = pool.get(id) || state.liked[id] || state.watchlist[id] ||
      state.watched[id] || state.passed[id];
    if (movie) entries.push({ movie, weight: Math.max(-1, Math.min(1.3, w)) });
  }
  return entries;
}
function tasteContext() {
  const entries = profileEntries();
  const positives = entries.filter((e) => e.weight > 0.3).length;
  return {
    profile: R.buildProfile(entries),
    hasProfile: positives >= 2,
    mood: state.mood,
    maxRuntime: state.maxRuntime,
    prefGenres: state.prefGenres || [],
    liked: Object.values(state.liked),
  };
}
function scoredPool(ctx, { includeSaved = false } = {}) {
  return [...pool.values()]
    .filter(isRecommendable)
    .filter((m) => !inMap("passed", m.id) && !inMap("liked", m.id) &&
      !inMap("watched", m.id) && (includeSaved || !inMap("watchlist", m.id)))
    .map((movie) => ({ movie, ...R.score(movie, ctx) }))
    .sort((a, b) => b.score - a.score);
}

/* ---------------- rendering helpers ---------------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const metaLine = (m) => [m.year, m.runtime ? `${m.runtime} min` : null,
  (m.genres || []).slice(0, 3).join(" · ")].filter(Boolean).join("  ·  ");

function cardHTML({ movie: m, match }, ctx, variant = "discover") {
  const reason = ctx ? R.reasons(m, ctx)[0] : "";
  const saved = inMap("watchlist", m.id);
  const loved = inMap("liked", m.id);
  const actions = variant === "watchlist"
    ? `<button class="mini-btn" data-action="watched" data-id="${m.id}">✓ Watched</button>
       <button class="mini-btn ${loved ? "is-loved" : ""}" data-action="like" data-id="${m.id}">♥</button>
       <button class="mini-btn" data-action="watchlist" data-id="${m.id}">Remove</button>`
    : variant === "watched"
    ? `<button class="mini-btn ${loved ? "is-loved" : ""}" data-action="like" data-id="${m.id}">♥ Love</button>
       <button class="mini-btn" data-action="details" data-id="${m.id}">Rate ★</button>`
    : `<button class="mini-btn ${saved ? "is-on" : ""}" data-action="watchlist" data-id="${m.id}">
         ${saved ? "✓ Saved" : "+ List"}</button>
       <button class="mini-btn ${loved ? "is-loved" : ""}" data-action="like" data-id="${m.id}">♥</button>
       <button class="mini-btn" data-action="pass" data-id="${m.id}" title="Not for me">✕</button>`;
  return `<article class="card">
    <button class="poster-wrap" data-action="details" data-id="${m.id}"
      aria-label="Details for ${esc(m.title)}">
      <img src="${esc(m.poster)}" alt="${esc(m.title)} poster" loading="lazy"
           onerror="this.style.display='none'">
      ${match ? `<span class="match">${match}% match</span>` : ""}
      ${m.rating ? `<span class="rating-chip">★ ${m.rating.toFixed(1)}</span>` : ""}
    </button>
    <div class="card-body">
      <div class="card-title" data-action="details" data-id="${m.id}">${esc(m.title)}</div>
      <div class="card-meta">${esc(metaLine(m))}</div>
      ${variant === "watched" && state.ratings[m.id]
        ? `<span class="user-rating">★ ${(state.ratings[m.id] * 2).toFixed(1)}</span>` : ""}
      ${variant === "watchlist" || variant === "watched"
        ? `<button class="row-menu" data-action="details" data-id="${m.id}"
             aria-label="More about ${esc(m.title)}">···</button>` : ""}
      ${reason ? `<div class="card-reason">${esc(reason)}</div>` : ""}
      <div class="card-actions">${actions}</div>
    </div>
  </article>`;
}
const renderCards = (el, items, ctx, variant) => {
  el.innerHTML = items.map((it) => cardHTML(it, ctx, variant)).join("");
};

let toastTimer;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------------- For You ---------------- */
let heroMovie = null;
let heroCandidates = [];

function renderHero(ctx, picks) {
  heroCandidates = picks.slice(0, 10);
  if (!heroMovie || !heroCandidates.some((p) => p.movie.id === heroMovie.id)) {
    heroMovie = heroCandidates[0]?.movie || null;
  }
  if (!heroMovie) return;
  const scored = heroCandidates.find((p) => p.movie.id === heroMovie.id);
  $("#hero-backdrop").style.backgroundImage =
    `url("${heroMovie.background || heroMovie.poster}")`;
  $("#hero-title").textContent = heroMovie.title;
  $("#hero-meta").textContent =
    `${scored ? scored.match + "% match  ·  " : ""}${metaLine(heroMovie)}` +
    (heroMovie.rating ? `  ·  ★ ${heroMovie.rating.toFixed(1)}` : "");
  $("#hero-reason").textContent = R.reasons(heroMovie, ctx).join("  ·  ");
  const btn = $("#hero-watchlist");
  btn.textContent = inMap("watchlist", heroMovie.id) ? "✓ In your watchlist" : "+ Watchlist";
  btn.classList.toggle("is-on", inMap("watchlist", heroMovie.id));
}

let tasteOffset = 0;
function renderTaste() {
  const loved = Object.keys(state.liked).length;
  const seed = (window.SEED_MOVIES || [])
    .slice().sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
  const items = [];
  for (let i = 0; i < 18 && i < seed.length; i++) {
    items.push(seed[(tasteOffset + i) % seed.length]);
  }
  $("#taste-grid").innerHTML = items.map((m) => `
    <button class="taste-item ${inMap("liked", m.id) ? "is-loved" : ""}"
      data-action="like" data-id="${m.id}" aria-pressed="${inMap("liked", m.id)}"
      title="${esc(m.title)} (${m.year || ""})">
      <img src="${esc(m.poster)}" alt="" loading="lazy" onerror="this.style.display='none'">
      <span class="taste-label">${esc(m.title)}</span>
    </button>`).join("");
  if (loved >= 5) {
    $("#taste-title").textContent = "Your taste profile";
    const tops = topTaste();
    $("#taste-hint").textContent =
      `Based on ${loved} loved films${tops ? " — you lean towards " + tops : ""}. ` +
      "Keep tapping films you love (or ✕ the ones you don't) and picks keep sharpening.";
  } else {
    $("#taste-title").textContent = "Teach ReelPick your taste";
    $("#taste-hint").textContent =
      `Tap a few films you love (${loved}/5 is a great start). Every pick after that is ` +
      "ranked against your taste — no account, it all stays in your browser.";
  }
}
function topTaste() {
  const counts = {};
  Object.values(state.liked).forEach((m) =>
    (m.genres || []).forEach((g) => { counts[g] = (counts[g] || 0) + 1; }));
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([g]) => g);
  return top.length ? top.join(", ") : "";
}

function renderForYou() {
  const ctx = tasteContext();
  const scored = scoredPool(ctx);
  const picks = R.mmr(scored.slice(0, 80), 18);
  renderHero(ctx, picks);
  renderTaste();
  renderCards($("#foryou-grid"), picks.slice(0, 12), ctx);
  $("#pool-status").textContent = poolStatus ||
    `${[...pool.values()].filter(isRecommendable).length} films in the pool`;

  // Because you loved X
  const likedList = Object.values(state.liked);
  const becauseBlock = $("#because-block");
  if (likedList.length) {
    const anchor = likedList[likedList.length - 1];
    const sims = R.similar(anchor,
      [...pool.values()].filter((m) => isRecommendable(m) &&
        !inMap("liked", m.id) && !inMap("passed", m.id) && !inMap("watched", m.id)), 12);
    if (sims.length) {
      becauseBlock.hidden = false;
      $("#because-title").textContent = `Because you loved ${anchor.title}`;
      renderCards($("#because-rail"),
        sims.map((movie) => ({ movie, ...R.score(movie, ctx) })), ctx);
    } else becauseBlock.hidden = true;
  } else becauseBlock.hidden = true;

  // Hidden gems: quality high, popularity low, still taste-aware.
  const gems = scored
    .filter((s) => (s.movie.rating || 0) >= 7.6 && s.parts.novelty > 0.35)
    .sort((a, b) => b.parts.novelty + b.score * 0.4 - (a.parts.novelty + a.score * 0.4));
  renderCards($("#gems-rail"), R.mmr(gems.slice(0, 40), 12, 0.65), ctx);

  // Wild cards: great films a bit outside the profile (epsilon exploration).
  const wild = scored
    .filter((s) => s.parts.quality > 0.55 && (!ctx.hasProfile || s.parts.sim < 0.22))
    .sort((a, b) => b.parts.quality - a.parts.quality);
  renderCards($("#wild-rail"), R.mmr(wild.slice(0, 50), 12, 0.55), ctx);
}

/* ---------------- Swipe deck ---------------- */
// The deck is the primary discovery surface. Each gesture is a labelled
// training signal with a deliberate strength:
//   pass (left)      -0.85  "not for me"
//   watchlist (right) +0.55 "interested"
//   loved it (♥)      +1.00 "seen it, loved it"
//   seen + stars      -1.10..+1.10, the most honest signal of all
// The queue itself is built by Recommender.buildDeck (active learning:
// exploit / explore / gem / wild-card lanes) and re-ranked every 5 swipes.
let deckQueue = [];
let deckHistory = [];       // for undo: { movie, prev: {map: value|null} }
let sessionSwipes = 0;
let sessionSaved = 0;
let deckBusy = false;
let ratingMovie = null;     // card currently showing the star overlay

function buildDeckQueue() {
  const ctx = tasteContext();
  const scored = scoredPool(ctx)
    .filter((s) => !deckHistory.some((h) => h.movie.id === s.movie.id &&
      sessionSwipes > 0 && h.session === true));
  deckQueue = R.buildDeck(scored, 24);
}
function currentCard() { return deckQueue[0] || null; }

function starsText(rating) {
  if (!rating) return "";
  const full = Math.round(rating / 2);
  return "★".repeat(full) + "☆".repeat(5 - full);
}
function swipeCardHTML(item, isTop) {
  const m = item.movie;
  const ctx = tasteContext();
  const why = R.reasons(m, ctx).join("  ·  ");
  const credits = [
    ...(m.director || []).slice(0, 1).map((d) =>
      `<span class="credit-chip">🎬 <strong>${esc(d)}</strong></span>`),
    ...(m.cast || []).slice(0, 3).map((c) =>
      `<span class="credit-chip">${esc(c)}</span>`),
    ...(m.genres || []).map((g) =>
      `<span class="credit-chip">${esc(g)}</span>`),
    m.country ? `<span class="credit-chip">${esc(m.country.split(",")[0])}</span>` : "",
    m.awards ? `<span class="credit-chip">🏆 ${esc(m.awards.split(".")[0])}</span>` : "",
  ].join("");
  return `<article class="swipe-card ${isTop ? "is-top" : "is-behind"}"
      data-deck-card="${m.id}" ${isTop ? "" : "aria-hidden='true'"}>
    <div class="swipe-media">
      <img src="${esc(m.poster || m.background)}" alt="${esc(m.title)} artwork"
           onerror="this.style.display='none'">
      <span class="slot-chip">${esc(item.slot)}</span>
      <span class="match-chip">${item.match}% match</span>
      <span class="stamp stamp-pass">Pass</span>
      <span class="stamp stamp-save">Watchlist</span>
      <span class="stamp stamp-seen">Seen it</span>
      <div class="swipe-title-block">
        <h2>${esc(m.title)}</h2>
        <p class="swipe-meta">${esc(metaLine(m))}</p>
      </div>
    </div>
    <div class="swipe-body">
      <div class="rating-row">
        ${m.rating ? `<span class="rating-pill"><span class="stars-text">${starsText(m.rating)}</span>
          IMDb ${m.rating.toFixed(1)}</span>` : ""}
        <span class="rating-pill predicted">For you ★ ${item.predicted.toFixed(1)} predicted</span>
      </div>
      <p class="fun-bio">${esc(R.funBio(m))}</p>
      <p class="swipe-desc">${esc(m.description)}</p>
      <div class="credit-chips">${credits}</div>
      ${why ? `<p class="swipe-why">Why you're seeing this: ${esc(why)}</p>` : ""}
      <button class="btn btn-ghost btn-small" data-action="details" data-id="${m.id}">
        Full details & trailer</button>
    </div>
    ${isTop && ratingMovie?.id === m.id ? `
    <div class="rate-overlay">
      <h3>How was ${esc(m.title)}?</h3>
      <p class="hint">Your stars are the strongest signal ReelPick gets.</p>
      <span class="stars">${[1,2,3,4,5].map((n) =>
        `<button data-deck-star="${n}" aria-label="Rate ${n} stars">★</button>`).join("")}</span>
      <div><button class="btn btn-ghost btn-small" data-deck="seen-skip">Skip rating</button></div>
    </div>` : ""}
  </article>`;
}

function renderDeck() {
  const deck = $("#deck");
  if (!deckQueue.length) buildDeckQueue();
  const [top, next] = deckQueue;
  if (!top) {
    deck.innerHTML = `<div class="swipe-card"><div class="deck-empty">
      <h3>Deck cleared 🎉</h3>
      <p>You've swiped through everything in the pool that fits tonight's mood.</p>
      <p class="hint">Loosen the mood or runtime above, or check your watchlist —
        that's where the good stuff landed.</p>
      <button class="btn btn-primary" data-nav="watchlist">Open watchlist</button>
    </div></div>`;
  } else {
    deck.innerHTML = (next ? swipeCardHTML(next, false) : "") +
      swipeCardHTML(top, true);
    attachDrag(deck.querySelector(".swipe-card.is-top"));
  }
  $("#deck-count").textContent = deckQueue.length
    ? `${sessionSwipes + 1} of ${sessionSwipes + deckQueue.length}` : "";
  const confidence = R.tasteConfidence(profileEntries());
  $("#confidence-label").textContent = `Taste confidence ${confidence}%`;
  $("#confidence-fill").style.width = `${confidence}%`;
  $("#deck-session").textContent = sessionSwipes
    ? `${sessionSwipes} swiped this session · ${sessionSaved} saved`
    : "Your first swipes teach the model fastest";
  $("#deck-undo").disabled = deckHistory.length === 0;
}

function snapshotPrev(id) {
  const prev = {};
  ["liked", "watchlist", "passed", "watched", "ratings"].forEach((map) => {
    prev[map] = inMap(map, id) ? state[map][id] : null;
  });
  return prev;
}
function restorePrev(id, prev) {
  Object.entries(prev).forEach(([map, value]) => {
    if (value === null) delete state[map][id];
    else state[map][id] = value;
  });
}

function deckAct(action, stars = 0) {
  const item = currentCard();
  if (!item || deckBusy) return;
  const m = item.movie;
  if (action === "seen") { ratingMovie = m; renderDeck(); return; }
  if (action === "seen-skip") { ratingMovie = null; renderDeck(); return; }

  deckBusy = true;
  if (navigator.vibrate) navigator.vibrate(action === "love" ? [18, 40, 18] : 14);
  deckHistory.push({ movie: m, prev: snapshotPrev(m.id), session: true, action });
  let direction = 0, label = "";
  if (action === "pass") {
    state.passed[m.id] = snapshot(m); delete state.liked[m.id];
    direction = -1; label = `Passed on “${m.title}”`;
  } else if (action === "watchlist") {
    state.watchlist[m.id] = snapshot(m); delete state.passed[m.id];
    direction = 1; sessionSaved++;
    label = `🔖 “${m.title}” → watchlist`;
  } else if (action === "love") {
    state.liked[m.id] = snapshot(m); delete state.passed[m.id];
    direction = 1; label = `♥ Loved “${m.title}”`;
  } else if (action === "rated") {
    state.watched[m.id] = snapshot(m);
    state.ratings[m.id] = stars;
    delete state.watchlist[m.id];
    if (stars >= 4) state.liked[m.id] = snapshot(m);
    if (stars <= 2) state.passed[m.id] = snapshot(m);
    direction = stars >= 3 ? 1 : -1;
    label = `Rated “${m.title}” ${stars}★`;
  }
  ratingMovie = null;
  sessionSwipes++;
  saveState();
  const chips = R.learningChips(m, direction);
  $("#learning-line").textContent =
    `${label} · Learning: ${chips.join("  ")}`;

  // Fly the card out, then advance. Re-rank the queue every 5 swipes so
  // the deck visibly adapts to what it just learned.
  const card = $("#deck .swipe-card.is-top");
  const fly = () => {
    deckQueue.shift();
    if (sessionSwipes % 5 === 0 || deckQueue.length < 6) {
      const keep = deckQueue.slice(0, 1);
      buildDeckQueue();
      deckQueue = [...keep, ...deckQueue.filter(
        (d) => d.movie.id !== keep[0]?.movie.id)];
      if (sessionSwipes % 5 === 0 && sessionSwipes > 0) {
        toast("Deck re-ranked around your latest swipes");
      }
    }
    deckBusy = false;
    renderDeck();
    renderForYou();
    if (!$("#view-watchlist").hidden) renderWatchlist();
    if (!$("#view-seen").hidden) renderSeen();
  };
  if (card && action !== "rated") {
    card.classList.add("is-flying");
    const x = action === "pass" ? -560 : action === "watchlist" ? 560 : 0;
    const y = action === "love" ? -420 : 40;
    card.style.transform =
      `translate(${x}px, ${y}px) rotate(${x / 18}deg)`;
    card.style.opacity = "0";
    setTimeout(fly, 230);
  } else fly();
}

function deckUndo() {
  const last = deckHistory.pop();
  if (!last || deckBusy) return;
  restorePrev(last.movie.id, last.prev);
  if (last.action === "watchlist") sessionSaved = Math.max(0, sessionSaved - 1);
  sessionSwipes = Math.max(0, sessionSwipes - 1);
  saveState();
  buildDeckQueue();
  deckQueue = deckQueue.filter((d) => d.movie.id !== last.movie.id);
  const ctx = tasteContext();
  const scored = { movie: last.movie, ...R.score(last.movie, ctx),
    slot: "Back again", predicted: 0 };
  scored.predicted = R.predictedRating(scored);
  deckQueue.unshift(scored);
  $("#learning-line").textContent = `↩ Brought back “${last.movie.title}”`;
  renderDeck();
  renderForYou();
}

function attachDrag(card) {
  if (!card) return;
  let startX = 0, startY = 0, dx = 0, dy = 0, dragging = false;
  card.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button") || ratingMovie) return;
    dragging = true; startX = e.clientX; startY = e.clientY; dx = dy = 0;
    card.setPointerCapture(e.pointerId);
  });
  card.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    dx = e.clientX - startX; dy = e.clientY - startY;
    card.style.transform =
      `translate(${dx}px, ${dy * 0.55}px) rotate(${dx / 22}deg)`;
    card.querySelector(".stamp-pass").style.opacity =
      Math.min(1, Math.max(0, -dx / 90));
    card.querySelector(".stamp-save").style.opacity =
      Math.min(1, Math.max(0, dx / 90));
    if (!card.dataset.ticked && Math.abs(dx) > 72) {
      card.dataset.ticked = "1";
      if (navigator.vibrate) navigator.vibrate(8);
    }
    if (Math.abs(dx) < 40) delete card.dataset.ticked;
    card.querySelector(".stamp-seen").style.opacity =
      Math.min(1, Math.max(0, -dy / 90)) * (Math.abs(dx) < 60 ? 1 : 0);
  });
  const release = () => {
    if (!dragging) return;
    dragging = false;
    if (dx > 72) deckAct("watchlist");
    else if (dx < -72) deckAct("pass");
    else if (dy < -80 && Math.abs(dx) < 70) {
      card.style.transform = ""; deckAct("seen");
    } else {
      card.classList.add("is-flying");
      card.style.transform = "";
      setTimeout(() => card.classList.remove("is-flying"), 320);
      card.querySelectorAll(".stamp").forEach((s) => { s.style.opacity = 0; });
    }
  };
  card.addEventListener("pointerup", release);
  card.addEventListener("pointercancel", release);
}

/* ---------------- Explore ---------------- */
let exploreSkip = 100;
let searchResults = null;

function exploreItems(ctx) {
  const genre = $("#filter-genre").value;
  const era = $("#filter-era").value;
  const minRating = parseFloat($("#filter-rating").value) || 0;
  const sort = $("#filter-sort").value;
  let items = (searchResults || [...pool.values()].filter(isRecommendable))
    .filter((m) => !genre || (m.genres || []).includes(genre))
    .filter((m) => {
      if (era === "") return true;
      if (era === "0") return m.year && m.year < 1980;
      const start = parseInt(era, 10);
      return m.year >= start && m.year < start + 10;
    })
    .filter((m) => (m.rating || 0) >= minRating)
    .map((movie) => ({ movie, ...R.score(movie, ctx) }));
  const by = {
    match: (a, b) => b.score - a.score,
    rating: (a, b) => (b.movie.rating || 0) - (a.movie.rating || 0),
    popular: (a, b) => (b.movie.popularity || 0) - (a.movie.popularity || 0),
    newest: (a, b) => (b.movie.year || 0) - (a.movie.year || 0),
    shortest: (a, b) => (a.movie.runtime || 999) - (b.movie.runtime || 999),
    gem: (a, b) => b.parts.novelty - a.parts.novelty,
  }[sort];
  items.sort(by);
  return items.slice(0, 60);
}
function renderExplore() {
  const ctx = tasteContext();
  const items = exploreItems(ctx);
  renderCards($("#explore-grid"), items, ctx);
  $("#explore-status").textContent = searchResults
    ? `${items.length} result${items.length === 1 ? "" : "s"} — clear the search to browse everything`
    : `Showing ${items.length} films from a pool of ${[...pool.values()].filter(isRecommendable).length}`;
}

async function runSearch() {
  const q = $("#search-input").value.trim();
  if (!q) { searchResults = null; renderExplore(); return; }
  $("#explore-status").textContent = `Searching for “${q}”…`;
  try {
    const res = await fetch(
      `${API}/catalog/movie/top/search=${encodeURIComponent(q)}.json`);
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    const hits = (data.metas || []).slice(0, 14);
    // Search hits are bare; fetch full metadata so cards can be scored.
    const details = await Promise.allSettled(hits.map(async (h) => {
      const r = await fetch(`${API}/meta/movie/${h.id}.json`);
      if (!r.ok) throw new Error(String(r.status));
      return slim((await r.json()).meta);
    }));
    searchResults = details.filter((d) => d.status === "fulfilled")
      .map((d) => d.value);
    searchResults.forEach(addToPool);
    if (!searchResults.length) toast(`No films found for “${q}”`);
  } catch {
    // Offline fallback: search what we already have.
    const needle = q.toLowerCase();
    searchResults = [...pool.values()].filter((m) =>
      m.title.toLowerCase().includes(needle) ||
      (m.director || []).join(" ").toLowerCase().includes(needle) ||
      (m.cast || []).join(" ").toLowerCase().includes(needle));
    toast("Live search unreachable — showing matches from your local pool");
  }
  renderExplore();
}

/* ---------------- Watchlist ---------------- */
function updateWatchlistBadge() {
  const n = Object.keys(state.watchlist).length;
  const badge = $("#watchlist-count");
  badge.textContent = n;
  badge.hidden = n === 0;
}
function renderWatchlist() {
  const ctx = tasteContext();
  let items = Object.values(state.watchlist)
    .map((movie) => ({ movie, ...R.score(movie, ctx) }))
    .sort((a, b) => b.score - a.score);
  if (wlFilter === "short") items = items.filter((i) => !i.movie.runtime || i.movie.runtime < 120);
  if (wlFilter === "top") items = items.filter((i) => i.match >= 80);
  renderCards($("#watchlist-grid"), items, ctx, "watchlist");
  $("#watchlist-empty").hidden = items.length > 0;
  $("#watchlist-hint").textContent = items.length
    ? `${items.length} film${items.length === 1 ? "" : "s"} saved, best match first. ` +
      "Saved in your browser only — export any time, it's your data."
    : "Saved in your browser only. Export it any time — it's your data.";
  $("#watchlist-subtitle").textContent = items.length
    ? `${items.length} movie${items.length === 1 ? "" : "s"}` : "";
}
let wlFilter = "all";
let seenFilter = "all";
function renderSeen() {
  const watched = Object.values(state.watched);
  const rated = watched.filter((m) => state.ratings[m.id]);
  const avg = rated.length
    ? (rated.reduce((a, m) => a + state.ratings[m.id], 0) / rated.length) * 2 : 0;
  const clarity = R.tasteConfidence(profileEntries());
  $("#seen-subtitle").textContent = watched.length
    ? `${watched.length} rated movie${watched.length === 1 ? "" : "s"}` : "";
  $("#seen-stats").innerHTML = `
    <div class="stat"><strong>★ ${avg ? avg.toFixed(1) : "—"}</strong><span>Avg. rating</span></div>
    <div class="stat"><strong>${watched.length}</strong><span>Watched</span></div>
    <div class="stat"><strong>${clarity}%</strong><span>Taste clarity</span></div>`;
  let items = watched.map((movie) => ({ movie, match: null }));
  if (seenFilter === "rated") {
    items = items.filter((i) => state.ratings[i.movie.id]);
  }
  if (seenFilter === "recent") items = items.reverse();
  else items.sort((a, b) =>
    (state.ratings[b.movie.id] || 0) - (state.ratings[a.movie.id] || 0));
  renderCards($("#watched-grid"), items, null, "watched");
  $("#seen-empty").hidden = watched.length > 0;
}
function renderProfile() {
  const confidence = R.tasteConfidence(profileEntries());
  $("#profile-confidence").textContent = `${confidence}%`;
  $("#profile-confidence-fill").style.width = `${confidence}%`;
  const genreCounts = {};
  [...Object.values(state.liked), ...Object.values(state.watchlist)]
    .forEach((m) => (m.genres || []).forEach((g) =>
      { genreCounts[g] = (genreCounts[g] || 0) + 1; }));
  (state.prefGenres || []).forEach((g) =>
    { genreCounts[g] = (genreCounts[g] || 0) + 2; });
  const topGenres = Object.entries(genreCounts)
    .sort((a, b) => b[1] - a[1]).slice(0, 6).map(([g]) => g);
  $("#profile-genres").innerHTML = topGenres.length
    ? topGenres.map((g) => `<span class="chip is-active">${esc(g)}</span>`).join("")
    : `<span class="hint">Swipe and rate a few films and they'll appear here.</span>`;
  const vibes = [...(state.prefVibes || []),
    state.mood !== "any" ? R.MOODS[state.mood]?.label : null].filter(Boolean);
  $("#profile-vibes").innerHTML = vibes.length
    ? [...new Set(vibes)].map((v) => `<span class="chip">${esc(v)}</span>`).join("")
    : `<span class="hint">Set a mood in Decide, or redo taste setup below.</span>`;
  $("#profile-stats").innerHTML = `
    <div class="stat"><strong>${Object.keys(state.liked).length}</strong><span>Loved</span></div>
    <div class="stat"><strong>${Object.keys(state.watchlist).length}</strong><span>Watchlist</span></div>
    <div class="stat"><strong>${Object.keys(state.watched).length}</strong><span>Seen</span></div>`;
}

function pickTonight() {
  const ctx = tasteContext();
  const items = Object.values(state.watchlist)
    .filter((m) => !state.maxRuntime || !m.runtime || m.runtime <= state.maxRuntime + 15)
    .map((movie) => ({ movie, ...R.score(movie, ctx) }));
  if (!items.length) {
    $("#pick-result").textContent =
      "Your watchlist is empty (or everything is longer than your time budget). Add a few films first.";
    return;
  }
  // Weighted random: better matches are likelier, but it's still a surprise.
  const weights = items.map((i) => Math.exp(i.score * 4));
  let roll = Math.random() * weights.reduce((a, b) => a + b, 0);
  let chosen = items[0];
  for (let i = 0; i < items.length; i++) {
    roll -= weights[i];
    if (roll <= 0) { chosen = items[i]; break; }
  }
  $("#pick-result").innerHTML =
    `Tonight: <a href="#" data-action="details" data-id="${chosen.movie.id}">` +
    `${esc(chosen.movie.title)}</a> (${chosen.movie.year || ""}) — ` +
    `${esc(R.reasons(chosen.movie, ctx)[0] || "trust the process")}. No more scrolling.`;
}

/* ---------------- detail modal ---------------- */
let modalMovie = null;
function openDetails(id) {
  const m = pool.get(id) || state.watchlist[id] || state.liked[id] || state.watched[id];
  if (!m) return;
  modalMovie = m;
  const ctx = tasteContext();
  const scored = R.score(m, ctx);
  $("#modal-hero").style.backgroundImage = `url("${m.background || m.poster}")`;
  $("#modal-title").textContent = m.title;
  $("#modal-meta").textContent = metaLine(m) +
    (m.country ? `  ·  ${m.country}` : "");
  $("#modal-pills").innerHTML =
    (m.rating ? `<span class="movie-pill"><span class="pill-star">★</span> ${m.rating.toFixed(1)} <small>IMDb</small></span>` : "") +
    `<span class="movie-pill match-pill">✦ ${scored.match}% taste match</span>`;
  $("#modal-reason").textContent = R.reasons(m, ctx).join("  ·  ");
  // Bio without its trailing synopsis sentence (full synopsis sits above)
  $("#modal-bio").textContent = R.funBio(m)
    .split(/(?<=[.!?])\s+/).slice(0, -1).join(" ");
  $("#modal-desc").textContent = m.description || "";
  const vibeChips = [...(m.genres || [])];
  $("#modal-chips").innerHTML = vibeChips
    .map((g) => `<span class="chip">${esc(g)}</span>`).join("");
  $("#where-btn").href =
    `https://www.justwatch.com/in/search?q=${encodeURIComponent(m.title)}`;
  $("#modal-links").innerHTML =
    (m.trailer ? `<a class="movie-link" target="_blank" rel="noopener"
      href="https://www.youtube.com/watch?v=${encodeURIComponent(m.trailer)}">▶ Trailer</a>` : "") +
    `<a class="movie-link" target="_blank" rel="noopener"
      href="https://www.imdb.com/title/${m.id}/">IMDb ↗</a>
     <a class="movie-link" target="_blank" rel="noopener"
      href="https://letterboxd.com/imdb/${m.id}/">Letterboxd ↗</a>
     <button class="movie-link" data-action="pass" data-id="${m.id}">Not for me</button>`;
  document.querySelector(".movie-page .modal").scrollTop = 0;
  $("#modal-credits").innerHTML =
    (m.director?.length ? `<strong>Directed by</strong> ${esc(m.director.join(", "))}<br>` : "") +
    (m.cast?.length ? `<strong>Starring</strong> ${esc(m.cast.join(", "))}<br>` : "") +
    (m.awards ? `<strong>Awards</strong> ${esc(m.awards)}` : "");
  renderModalActions();
  renderStars();
  const sims = R.similar(m, [...pool.values()].filter(isRecommendable), 10);
  renderCards($("#modal-similar"),
    sims.map((movie) => ({ movie, ...R.score(movie, ctx) })), ctx);
  $("#modal-backdrop").hidden = false;
  document.body.style.overflow = "hidden";
}
function renderModalActions() {
  const m = modalMovie;
  if (!m) return;
  const saved = inMap("watchlist", m.id);
  const loved = inMap("liked", m.id);
  const seen = inMap("watched", m.id);
  $("#modal-actions").innerHTML = `
    <button class="movie-action ${seen ? "is-on" : ""}" data-action="watched" data-id="${m.id}">
      <span>✓</span>Seen</button>
    <button class="movie-action action-loved ${loved ? "is-on" : ""}" data-action="like" data-id="${m.id}">
      <span>${loved ? "♥" : "♡"}</span>Loved</button>
    <button class="movie-action ${saved ? "is-on" : ""}" data-action="watchlist" data-id="${m.id}">
      <span>🔖</span>${saved ? "Saved" : "Watchlist"}</button>`;
}
function renderStars() {
  const current = state.ratings[modalMovie?.id] || 0;
  $("#stars").innerHTML = [1, 2, 3, 4, 5].map((n) =>
    `<button data-star="${n}" class="${n <= current ? "is-lit" : ""}"
      aria-label="Rate ${n} stars">★</button>`).join("");
}
function closeModal() {
  $("#modal-backdrop").hidden = true;
  $("#settings-backdrop").hidden = true;
  document.body.style.overflow = "";
}

/* ---------------- actions ---------------- */
function snapshot(m) {
  const { id, title, year, rating, runtime, genres, director, cast, country,
          description, poster, background, popularity, trailer, awards } = m;
  return { id, title, year, rating, runtime, genres, director, cast, country,
           description, poster, background, popularity, trailer, awards };
}
function toggleIn(map, movie, onMsg, offMsg) {
  if (inMap(map, movie.id)) { delete state[map][movie.id]; toast(offMsg); }
  else { state[map][movie.id] = snapshot(movie); toast(onMsg); }
}
function handleAction(action, id) {
  const movie = pool.get(id) || state.watchlist[id] || state.liked[id] ||
    state.watched[id] || (window.SEED_MOVIES || []).find((m) => m.id === id);
  if (!movie) return;
  if (action === "details") { openDetails(id); return; }
  if (action === "watchlist") {
    toggleIn("watchlist", movie, `Saved “${movie.title}” to your watchlist`,
      `Removed “${movie.title}” from your watchlist`);
  } else if (action === "like") {
    toggleIn("liked", movie, `♥ Loved “${movie.title}” — picks updated`,
      `Un-loved “${movie.title}”`);
    delete state.passed[id];
  } else if (action === "pass") {
    state.passed[id] = snapshot(movie);
    delete state.liked[id];
    toast(`Got it — fewer films like “${movie.title}”`);
    if (modalMovie?.id === id) closeModal();
  } else if (action === "watched") {
    state.watched[id] = snapshot(movie);
    delete state.watchlist[id];
    toast(`Marked “${movie.title}” as watched — rate it below to sharpen picks`);
  }
  saveState();
  renderAll();
  if (!$("#modal-backdrop").hidden && modalMovie?.id === id) {
    renderModalActions(); renderStars();
  }
}
document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-nav]");
  if (nav) { e.preventDefault(); switchView(nav.dataset.nav); return; }
  const star = e.target.closest("[data-star]");
  if (star && modalMovie) {
    const n = parseInt(star.dataset.star, 10);
    state.ratings[modalMovie.id] = n;
    state.watched[modalMovie.id] = snapshot(modalMovie);
    delete state.watchlist[modalMovie.id];
    if (n >= 4) state.liked[modalMovie.id] = snapshot(modalMovie);
    saveState(); renderStars(); renderAll();
    toast(`Rated “${modalMovie.title}” ${n}★`);
    return;
  }
  const el = e.target.closest("[data-action]");
  if (el) { e.preventDefault(); handleAction(el.dataset.action, el.dataset.id); }
});

/* ---------------- navigation ---------------- */
function switchView(name) {
  document.body.classList.toggle("is-decide", name === "swipe");
  document.body.classList.toggle("is-dark-list",
    name === "watchlist" || name === "seen");
  if (name === "swipe") window.scrollTo(0, 0);
  ["foryou", "swipe", "explore", "watchlist", "seen", "profile"].forEach((v) => {
    $(`#view-${v}`).hidden = v !== name;
  });
  const navName = name === "explore" ? "foryou" : name;
  $$(".tab").forEach((t) => t.classList.toggle("is-active", t.dataset.nav === navName));
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (name === "swipe") renderDeck();
  if (name === "explore") renderExplore();
  if (name === "watchlist") renderWatchlist();
  if (name === "seen") renderSeen();
  if (name === "profile") { renderProfile(); renderTaste(); }
}
function renderAll() {
  renderDeck();
  renderForYou();
  if (!$("#view-explore").hidden) renderExplore();
  if (!$("#view-watchlist").hidden) renderWatchlist();
  if (!$("#view-seen").hidden) renderSeen();
  if (!$("#view-profile").hidden) renderProfile();
  updateWatchlistBadge();
}

/* ---------------- export / import / share ---------------- */
function exportData() {
  const payload = { app: "reelpick", version: 1,
    exportedAt: new Date().toISOString(), state };
  const blob = new Blob([JSON.stringify(payload, null, 2)],
    { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "reelpick-watchlist.json";
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Exported your watchlist & taste profile");
}
async function importData(file) {
  try {
    const payload = JSON.parse(await file.text());
    const incoming = payload.state || payload;
    if (!incoming || typeof incoming !== "object" || !incoming.watchlist) {
      throw new Error("bad file");
    }
    state = { ...blankState(), ...incoming };
    Object.values(state.watchlist).forEach(addToPool);
    Object.values(state.liked).forEach(addToPool);
    saveState(); renderAll();
    toast("Imported — welcome back");
  } catch { toast("That file doesn't look like a ReelPick export"); }
}
async function shareLink() {
  const ids = Object.keys(state.watchlist);
  if (!ids.length) { toast("Add something to your watchlist first"); return; }
  const url = `${location.origin}${location.pathname}#w=${ids.join(",")}`;
  try {
    await navigator.clipboard.writeText(url);
    toast("Share link copied — whoever opens it gets these films in their watchlist");
  } catch { window.prompt("Copy your share link:", url); }
}
async function importFromHash() {
  const match = location.hash.match(/#w=([tt0-9,]+)/);
  if (!match) return;
  const ids = match[1].split(",").filter((id) => /^tt\d+$/.test(id)).slice(0, 50);
  history.replaceState(null, "", location.pathname);
  if (!ids.length) return;
  toast(`Adding ${ids.length} shared film${ids.length === 1 ? "" : "s"}…`);
  const results = await Promise.allSettled(ids.map(async (id) => {
    if (state.watchlist[id]) return;
    const known = pool.get(id);
    if (known) { state.watchlist[id] = snapshot(known); return; }
    const r = await fetch(`${API}/meta/movie/${id}.json`);
    if (!r.ok) throw new Error(String(r.status));
    const movie = slim((await r.json()).meta);
    addToPool(movie);
    state.watchlist[id] = snapshot(movie);
  }));
  saveState(); renderAll(); switchView("watchlist");
  const ok = results.filter((r) => r.status === "fulfilled").length;
  toast(`Added ${ok} shared film${ok === 1 ? "" : "s"} to your watchlist`);
}

/* ---------------- onboarding ---------------- */
const SETUP_GENRES = ["Drama", "Crime", "Sci-Fi", "Mystery", "Comedy",
  "Romance", "Thriller", "Animation", "Action", "Horror"];
const SETUP_MOODS = [["cozy", "Cozy"], ["mindbend", "Mind-bending"],
  ["tearjerker", "Emotional"], ["adrenaline", "Thrilling"],
  ["date", "Date night"], ["laugh", "Uplifting"]];
const SETUP_VIBES = ["Visually stunning", "Character-driven", "Slow burn",
  "Plot twists", "Feel-good", "Dark & gritty"];
function chipGroup(el, items, selected, max) {
  el.innerHTML = items.map(([value, label]) =>
    `<button class="chip ${selected.includes(value) ? "is-active" : ""}"
       data-value="${esc(value)}">${esc(label)}</button>`).join("");
  el.onclick = (e) => {
    const chip = e.target.closest("[data-value]");
    if (!chip) return;
    const active = el.querySelectorAll(".chip.is-active");
    if (!chip.classList.contains("is-active") && max && active.length >= max) {
      toast(`Pick up to ${max} — tap one to swap it out`);
      return;
    }
    chip.classList.toggle("is-active");
  };
}
const picked = (sel) => [...document.querySelectorAll(`${sel} .chip.is-active`)]
  .map((c) => c.dataset.value);
function showOnboarding(redo = false) {
  chipGroup($("#setup-genres"), SETUP_GENRES.map((g) => [g, g]),
    state.prefGenres || [], 5);
  chipGroup($("#setup-moods"), SETUP_MOODS,
    state.mood !== "any" ? [state.mood] : [], 3);
  chipGroup($("#setup-vibes"), SETUP_VIBES.map((v) => [v, v]),
    state.prefVibes || [], 3);
  $$("#setup-runtime .chip").forEach((c) =>
    c.classList.toggle("is-active",
      parseInt(c.dataset.runtime, 10) === (state.maxRuntime || 0)));
  $("#onboard-splash").hidden = redo;
  $("#onboard-setup").hidden = !redo;
  $("#onboarding").hidden = false;
  document.body.style.overflow = "hidden";
}
function hideOnboarding() {
  $("#onboarding").hidden = true;
  document.body.style.overflow = "";
}
function initOnboarding() {
  $("#onboard-start").addEventListener("click", () => {
    $("#onboard-splash").hidden = true;
    $("#onboard-setup").hidden = false;
  });
  $("#onboard-skip").addEventListener("click", () => {
    state.onboarded = true; saveState(); hideOnboarding();
  });
  $("#setup-runtime").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-runtime]");
    if (!chip) return;
    $$("#setup-runtime .chip").forEach((c) =>
      c.classList.toggle("is-active", c === chip));
  });
  $("#onboard-continue").addEventListener("click", () => {
    state.prefGenres = picked("#setup-genres");
    state.prefVibes = picked("#setup-vibes");
    const moods = picked("#setup-moods");
    if (moods.length) state.mood = moods[0];
    const runtime = document.querySelector("#setup-runtime .chip.is-active");
    state.maxRuntime = runtime ? parseInt(runtime.dataset.runtime, 10) : 0;
    state.onboarded = true;
    saveState();
    const runtimeSel = $("#max-runtime");
    if ([...runtimeSel.options].some((o) => o.value === String(state.maxRuntime))) {
      runtimeSel.value = String(state.maxRuntime);
    }
    $$("#mood-chips .chip").forEach((c) =>
      c.classList.toggle("is-active", c.dataset.mood === state.mood));
    hideOnboarding();
    heroMovie = null; buildDeckQueue(); renderAll(); refreshPool();
    switchView("swipe");
    toast("Taste saved — your deck is tuned to it");
  });
  const hasSignals = Object.keys(state.liked).length ||
    Object.keys(state.watchlist).length || Object.keys(state.watched).length;
  if (!state.onboarded && !hasSignals) showOnboarding();
  else if (!state.onboarded) { state.onboarded = true; saveState(); }
}

/* ---------------- wiring ---------------- */
function init() {
  // Mood chips
  $("#mood-chips").innerHTML = Object.entries(R.MOODS).map(([key, mood]) =>
    `<button class="chip ${state.mood === key ? "is-active" : ""}" data-mood="${key}">
       ${mood.label}</button>`).join("");
  $("#mood-chips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-mood]");
    if (!chip) return;
    state.mood = chip.dataset.mood;
    saveState();
    $$("#mood-chips .chip").forEach((c) =>
      c.classList.toggle("is-active", c.dataset.mood === state.mood));
    heroMovie = null;
    buildDeckQueue();
    renderDeck();
    renderForYou();
    refreshPool();
    document.dispatchEvent(new Event("reelpick:filters"));
  });
  const runtimeSel = $("#max-runtime");
  runtimeSel.value = String(state.maxRuntime || 0);
  runtimeSel.addEventListener("change", () => {
    state.maxRuntime = parseInt(runtimeSel.value, 10) || 0;
    saveState(); heroMovie = null; buildDeckQueue(); renderDeck(); renderForYou();
  });

  // Genre filter options
  const genres = ["Action", "Adventure", "Animation", "Biography", "Comedy",
    "Crime", "Documentary", "Drama", "Family", "Fantasy", "History", "Horror",
    "Mystery", "Romance", "Sci-Fi", "Sport", "Thriller", "War", "Western"];
  $("#filter-genre").innerHTML = `<option value="">All genres</option>` +
    genres.map((g) => `<option>${g}</option>`).join("");
  ["filter-genre", "filter-era", "filter-rating", "filter-sort"].forEach((id) =>
    $(`#${id}`).addEventListener("change", async () => {
      if (id === "filter-genre" && $("#filter-genre").value) {
        const g = $("#filter-genre").value;
        const have = [...pool.values()]
          .filter((m) => (m.genres || []).includes(g)).length;
        if (have < 40) {
          $("#explore-status").textContent = `Loading more ${g} films…`;
          try {
            await fetchCatalog(`top/genre=${encodeURIComponent(g)}&skip=0`);
            await fetchCatalog(`top/genre=${encodeURIComponent(g)}&skip=50`);
            cachePool();
          } catch { /* offline: show what we have */ }
        }
      }
      renderExplore();
    }));

  $("#search-btn").addEventListener("click", runSearch);
  $("#search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runSearch();
  });
  $("#search-input").addEventListener("input", (e) => {
    if (!e.target.value.trim() && searchResults) {
      searchResults = null; renderExplore();
    }
  });
  $("#explore-more").addEventListener("click", async (e) => {
    e.target.disabled = true;
    e.target.textContent = "Loading…";
    const g = $("#filter-genre").value;
    try {
      await fetchCatalog(g
        ? `top/genre=${encodeURIComponent(g)}&skip=${exploreSkip}`
        : `top/skip=${exploreSkip}`);
      exploreSkip += 50;
      cachePool();
    } catch { toast("Couldn't load more right now — check your connection"); }
    e.target.disabled = false;
    e.target.textContent = "Load more films";
    renderExplore();
  });

  $("#hero-watchlist").addEventListener("click", () => {
    if (heroMovie) handleAction("watchlist", heroMovie.id);
  });
  $("#hero-details").addEventListener("click", () => {
    if (heroMovie) openDetails(heroMovie.id);
  });
  $("#hero-shuffle").addEventListener("click", () => {
    if (heroCandidates.length < 2) return;
    // Weighted shuffle: top picks stay likelier than the tail.
    const weights = heroCandidates.map((_, i) => 1 / (i + 1));
    let roll = Math.random() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < heroCandidates.length; i++) {
      roll -= weights[i];
      if (roll <= 0) { heroMovie = heroCandidates[i].movie; break; }
    }
    renderForYou();
  });
  $("#taste-more").addEventListener("click", () => {
    tasteOffset = (tasteOffset + 18) % Math.max(1, (window.SEED_MOVIES || []).length);
    renderTaste();
  });

  $("#pick-tonight").addEventListener("click", pickTonight);
  $("#export-btn").addEventListener("click", exportData);
  $("#share-btn").addEventListener("click", shareLink);
  $("#import-file").addEventListener("change", (e) => {
    if (e.target.files[0]) importData(e.target.files[0]);
    e.target.value = "";
  });

  $("#modal-close").addEventListener("click", closeModal);
  $("#modal-backdrop").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  $("#settings-backdrop").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  $("#open-settings").addEventListener("click", () => {
    const loved = Object.keys(state.liked).length;
    const saved = Object.keys(state.watchlist).length;
    const watched = Object.keys(state.watched).length;
    const passed = Object.keys(state.passed).length;
    $("#taste-summary").innerHTML =
      `<p>♥ ${loved} loved · 🔖 ${saved} in watchlist · ✓ ${watched} watched · ✕ ${passed} passed` +
      (topTaste() ? `<br>Your taste leans: <strong>${esc(topTaste())}</strong>` : "") + "</p>";
    $("#settings-backdrop").hidden = false;
  });
  $("#settings-close").addEventListener("click", closeModal);
  $("#settings-export").addEventListener("click", exportData);
  $("#reset-btn").addEventListener("click", () => {
    if (!window.confirm("Reset your taste profile, watchlist and ratings? This can't be undone.")) return;
    state = blankState();
    saveState(); closeModal(); heroMovie = null; renderAll();
    toast("Fresh start — teach ReelPick your taste again");
  });

  $("#deck-actions").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-deck]");
    if (btn) deckAct(btn.dataset.deck);
  });
  $("#deck").addEventListener("click", (e) => {
    const star = e.target.closest("[data-deck-star]");
    if (star) { deckAct("rated", parseInt(star.dataset.deckStar, 10)); return; }
    const btn = e.target.closest("[data-deck]");
    if (btn) deckAct(btn.dataset.deck);
  });
  $("#deck-undo").addEventListener("click", deckUndo);
  document.addEventListener("keydown", (e) => {
    if ($("#view-swipe").hidden || !$("#modal-backdrop").hidden) return;
    if (e.target.matches("input, select, textarea")) return;
    const key = e.key.toLowerCase();
    if (e.key === "ArrowLeft") deckAct("pass");
    else if (e.key === "ArrowRight") deckAct("watchlist");
    else if (e.key === "ArrowUp") { e.preventDefault(); deckAct("seen"); }
    else if (key === "l") deckAct("love");
    else if (key === "u") deckUndo();
  });

  // Explore mood / genre tiles (poster-colour blocks)
  const tileColours = ["#bf2a1e", "#6b7248", "#8a5a2b", "#3d4a63",
    "#7a3b4f", "#b97a14", "#4c5a3a", "#93392c"];
  const moodTiles = [["cozy", "Cozy", "warm & easy"], ["mindbend", "Mind-bending", "thinky picks"],
    ["tearjerker", "Emotional", "have tissues ready"], ["adrenaline", "Thrilling", "pulse up"],
    ["laugh", "Just laugh", "zero homework"], ["scared", "Scare me", "lights off"]];
  $("#mood-tiles").innerHTML = moodTiles.map(([key, label, sub], i) =>
    `<button class="tile" data-mood-tile="${key}"
       style="background:${tileColours[i % tileColours.length]}">${label}<small>${sub}</small></button>`).join("");
  const genreTiles = ["Drama", "Crime", "Sci-Fi", "Comedy", "Romance", "Thriller", "Animation", "Horror"];
  $("#genre-tiles").innerHTML = genreTiles.map((g, i) =>
    `<button class="tile" data-genre-tile="${g}"
       style="background:${tileColours[(i + 3) % tileColours.length]}">${g}<small>browse ${g.toLowerCase()}</small></button>`).join("");
  $("#mood-tiles").addEventListener("click", (e) => {
    const t = e.target.closest("[data-mood-tile]");
    if (!t) return;
    state.mood = t.dataset.moodTile; saveState();
    $$("#mood-chips .chip").forEach((c) =>
      c.classList.toggle("is-active", c.dataset.mood === state.mood));
    heroMovie = null; buildDeckQueue(); renderAll(); refreshPool();
    switchView("swipe");
    toast(`Mood set: ${R.MOODS[state.mood].label} — deck updated`);
  });
  $("#genre-tiles").addEventListener("click", async (e) => {
    const t = e.target.closest("[data-genre-tile]");
    if (!t) return;
    $("#filter-genre").value = t.dataset.genreTile;
    $("#filter-genre").dispatchEvent(new Event("change"));
    $("#explore-grid").scrollIntoView({ behavior: "smooth" });
  });

  // Discover chips
  $$("[data-discover]").forEach((chip) => chip.addEventListener("click", () => {
    $$("[data-discover]").forEach((c) => c.classList.toggle("is-active", c === chip));
    const kind = chip.dataset.discover;
    if (kind === "explore") switchView("explore");
    else if (kind === "new" || kind === "classics") {
      $("#filter-era").value = kind === "new" ? "2020" : "0";
      searchResults = null; switchView("explore"); renderExplore();
    }
  }));

  $$("[data-seen-filter]").forEach((chip) => chip.addEventListener("click", () => {
    $$("[data-seen-filter]").forEach((c) => c.classList.toggle("is-active", c === chip));
    seenFilter = chip.dataset.seenFilter;
    renderSeen();
  }));

  // Watchlist filter chips
  $$("[data-wl-filter]").forEach((chip) => chip.addEventListener("click", () => {
    $$("[data-wl-filter]").forEach((c) => c.classList.toggle("is-active", c === chip));
    wlFilter = chip.dataset.wlFilter;
    renderWatchlist();
  }));

  const updateFilterPill = () => {
    const moodLabel = R.MOODS[state.mood]?.label || "Surprise me";
    const runtimeLabel = state.maxRuntime ? ` · < ${state.maxRuntime} min` : "";
    $("#filter-pill").textContent = `${moodLabel}${runtimeLabel} ▾`;
  };
  updateFilterPill();
  $("#filter-pill").addEventListener("click", () => {
    const sheet = $("#tonight-panel");
    sheet.hidden = !sheet.hidden;
    $("#filter-pill").setAttribute("aria-expanded", String(!sheet.hidden));
  });
  $("#filter-done").addEventListener("click", () => {
    $("#tonight-panel").hidden = true;
    $("#filter-pill").setAttribute("aria-expanded", "false");
  });
  document.addEventListener("reelpick:filters", updateFilterPill);

  initOnboarding();
  $("#profile-export").addEventListener("click", exportData);
  $("#profile-reset").addEventListener("click", () => $("#reset-btn").click());
  $("#redo-setup").addEventListener("click", () => showOnboarding(true));

  // Restore saved films into the pool so they render/score offline.
  [state.liked, state.watchlist, state.watched].forEach((map) =>
    Object.values(map).forEach(addToPool));

  renderAll();
  refreshPool();
  importFromHash();

  if ("serviceWorker" in navigator &&
      (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* optional */ });
  }
}
document.addEventListener("DOMContentLoaded", init);
