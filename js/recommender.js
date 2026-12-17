// ReelPick's recommendation engine — pure functions, no DOM, no network.
// Runs in the browser (window.Recommender) and in Node for tests.
//
// How a pick is scored:
//   1. Content-based filtering. Every film becomes a sparse feature vector
//      (genres, director, cast, country, decade, synopsis keywords). Your
//      taste profile is the weighted centroid of films you loved, watchlisted
//      and rated, minus the centroid of films you passed on. Cosine
//      similarity to that profile is the core signal.
//   2. Quality prior. A Bayesian-shrunk rating: an 8.9 from a handful of
//      viewers counts for less than an 8.4 everyone has seen. Popularity
//      stands in for vote count.
//   3. Session intent. Tonight's mood and time budget boost or penalise.
//   4. Novelty. A small bonus for high quality + low popularity, so hidden
//      gems can surface instead of only the obvious hits.
//   5. MMR re-ranking. Maximal Marginal Relevance keeps the final list
//      diverse instead of twelve near-identical films.
(function (global) {
  "use strict";

  const STOP = new Set(("the a an and or of to in is are was were be been with " +
    "for on at by from as his her he she they them their who whom when where " +
    "while into after before over under between through during out up down " +
    "one two man woman young old new life world story film must finds find " +
    "becomes become begins begin takes take sets set goes go come comes " +
    "years year day days night time way ways part parts").split(" "));

  const MOODS = {
    any:       { label: "Surprise me",   genres: {}, keywords: [] },
    cozy:      { label: "Cozy & warm",   genres: { Comedy: 1, Family: 1, Romance: 0.7, Animation: 0.7, Drama: 0.3 },
                 keywords: ["friendship", "family", "love", "home", "journey", "heart"] },
    mindbend:  { label: "Mind-bending",  genres: { "Sci-Fi": 1, Mystery: 0.8, Thriller: 0.6, Drama: 0.2 },
                 keywords: ["dream", "memory", "time", "reality", "identity", "secret", "mind"] },
    adrenaline:{ label: "Adrenaline",    genres: { Action: 1, Thriller: 0.8, Adventure: 0.6, Crime: 0.4 },
                 keywords: ["chase", "mission", "revenge", "escape", "battle", "killer"] },
    tearjerker:{ label: "Make me cry",   genres: { Drama: 1, Romance: 0.7, Biography: 0.4 },
                 keywords: ["loss", "death", "love", "father", "mother", "illness", "grief"] },
    laugh:     { label: "Just laugh",    genres: { Comedy: 1.2, Animation: 0.4 },
                 keywords: ["friends", "wedding", "school", "trip", "chaos"] },
    date:      { label: "Date night",    genres: { Romance: 1, Comedy: 0.7, Drama: 0.5 },
                 keywords: ["love", "relationship", "couple", "meet", "heart"] },
    scared:    { label: "Scare me",      genres: { Horror: 1.2, Mystery: 0.5, Thriller: 0.5 },
                 keywords: ["haunted", "killer", "dark", "fear", "creature", "house"] },
    epic:      { label: "Big & epic",    genres: { Adventure: 1, Action: 0.6, Fantasy: 0.8, War: 0.6, History: 0.5 },
                 keywords: ["kingdom", "war", "quest", "empire", "battle", "world"] },
  };

  function tokens(text) {
    return (text || "").toLowerCase().replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
  }

  // Sparse feature vector for a film: { featureName: weight }
  function vectorize(movie) {
    const v = {};
    const add = (k, w) => { v[k] = (v[k] || 0) + w; };
    (movie.genres || []).forEach((g) => add("genre:" + g, 3));
    (movie.director || []).forEach((d) => add("director:" + d, 4));
    (movie.cast || []).slice(0, 4).forEach((c) => add("cast:" + c, 1.4));
    (movie.country || "").split(",").map((s) => s.trim()).filter(Boolean)
      .forEach((c) => add("country:" + c, 0.7));
    if (movie.year) add("decade:" + Math.floor(movie.year / 10) * 10, 1);
    const seen = {};
    tokens(movie.description).forEach((w) => { seen[w] = (seen[w] || 0) + 1; });
    Object.entries(seen).forEach(([w, n]) => add("kw:" + w, 0.55 * Math.sqrt(n)));
    return v;
  }

  function norm(v) {
    let s = 0;
    for (const k in v) s += v[k] * v[k];
    return Math.sqrt(s) || 1;
  }

  function cosine(a, b) {
    if (!a || !b) return 0;
    const [small, big] = Object.keys(a).length < Object.keys(b).length ? [a, b] : [b, a];
    let dot = 0;
    for (const k in small) if (big[k]) dot += small[k] * big[k];
    return dot / (norm(a) * norm(b));
  }

  // Weighted centroid of film vectors. weights may be negative (passes).
  function buildProfile(entries) {
    // entries: [{ movie, weight }]
    const profile = {};
    let total = 0;
    for (const { movie, weight } of entries) {
      if (!movie || !weight) continue;
      const v = vectorize(movie);
      const n = norm(v);
      for (const k in v) profile[k] = (profile[k] || 0) + (v[k] / n) * weight;
      total += Math.abs(weight);
    }
    if (total) for (const k in profile) profile[k] /= total;
    return profile;
  }

  // Bayesian-shrunk quality in [0,1]. Popularity proxies vote volume.
  function quality(movie) {
    const r = movie.rating || 6.5;
    const votes = Math.log10(10 + (movie.popularity || 0) * 40); // ~1..3.5
    const prior = 6.7, strength = 1.6;
    const shrunk = (r * votes + prior * strength) / (votes + strength);
    return Math.max(0, Math.min(1, (shrunk - 5) / 4.5));
  }

  function moodFit(movie, moodKey) {
    const mood = MOODS[moodKey] || MOODS.any;
    const genreNames = Object.keys(mood.genres);
    if (!genreNames.length) return 0.5;
    let hit = 0, max = 0;
    for (const g of genreNames) {
      max += mood.genres[g];
      if ((movie.genres || []).includes(g)) hit += mood.genres[g];
    }
    const words = new Set(tokens(movie.description));
    const kwHit = mood.keywords.filter((k) => words.has(k)).length;
    return Math.min(1, (hit / Math.max(1, max * 0.55)) * 0.85 + kwHit * 0.06);
  }

  function runtimeFit(movie, maxRuntime) {
    if (!maxRuntime || !movie.runtime) return 0.6;
    if (movie.runtime <= maxRuntime) return 1;
    const over = movie.runtime - maxRuntime;
    return Math.max(0, 1 - over / 60); // an hour over budget = no fit
  }

  // Score one film. Returns { score, match, parts } — match is a friendly
  // 55..99 percentage, calibrated so a decent pick reads ~75%.
  function score(movie, ctx) {
    const { profile, hasProfile, mood = "any", maxRuntime = 0 } = ctx;
    const sim = hasProfile ? cosine(vectorize(movie), profile) : 0;
    const q = quality(movie);
    const mf = moodFit(movie, mood);
    const rf = runtimeFit(movie, maxRuntime);
    const pop = Math.min(1, Math.log10(1 + (movie.popularity || 0)) / 2.6);
    const novelty = q * (1 - pop); // hidden-gem signal

    let s;
    if (hasProfile) {
      s = 0.46 * sim + 0.22 * q + 0.17 * mf + 0.08 * rf + 0.07 * novelty;
    } else {
      // Cold start: lean on quality + tonight's mood, still surface gems.
      s = 0.42 * q + 0.33 * mf + 0.12 * rf + 0.13 * novelty;
    }
    const match = Math.round(55 + 44 / (1 + Math.exp(-(s - 0.42) * 7)));
    return { score: s, match: Math.min(99, match),
             parts: { sim, quality: q, mood: mf, runtime: rf, novelty } };
  }

  // Maximal Marginal Relevance: greedily pick the next film balancing
  // score against similarity to films already picked.
  function mmr(scored, count, lambda = 0.74) {
    const pool = scored.slice();
    const picked = [];
    const vectors = new Map(pool.map((p) => [p.movie.id, vectorize(p.movie)]));
    while (picked.length < count && pool.length) {
      let best = null, bestVal = -Infinity;
      for (const cand of pool) {
        let redundancy = 0;
        for (const p of picked) {
          redundancy = Math.max(redundancy,
            cosine(vectors.get(cand.movie.id), vectors.get(p.movie.id)));
        }
        const val = lambda * cand.score - (1 - lambda) * redundancy;
        if (val > bestVal) { bestVal = val; best = cand; }
      }
      picked.push(best);
      pool.splice(pool.indexOf(best), 1);
    }
    return picked;
  }

  // Human-readable "why this film" reasons.
  function reasons(movie, ctx) {
    const { liked = [], mood = "any" } = ctx;
    const out = [];
    // Closest loved film by content similarity.
    let best = null, bestSim = 0;
    const mv = vectorize(movie);
    for (const m of liked) {
      const s = cosine(mv, vectorize(m));
      if (s > bestSim) { bestSim = s; best = m; }
    }
    if (best && bestSim > 0.18) out.push(`Because you loved ${best.title}`);
    const sharedDirector = (movie.director || [])
      .find((d) => liked.some((m) => (m.director || []).includes(d)));
    if (sharedDirector && !out.length) out.push(`More from ${sharedDirector}`);
    const moodDef = MOODS[mood];
    if (moodDef && mood !== "any" && moodFit(movie, mood) > 0.55) {
      out.push(`Fits a “${moodDef.label.toLowerCase()}” night`);
    }
    const pop = Math.min(1, Math.log10(1 + (movie.popularity || 0)) / 2.6);
    if ((movie.rating || 0) >= 7.8 && pop < 0.45) out.push("A hidden gem — highly rated, underseen");
    else if ((movie.rating || 0) >= 8.4) out.push(`Rated ${movie.rating.toFixed(1)} — an all-timer`);
    if (movie.runtime && movie.runtime <= 100) out.push(`Only ${movie.runtime} minutes`);
    if (!out.length && movie.genres?.length) {
      out.push(`${movie.genres.slice(0, 2).join(" · ")}${movie.year ? " · " + movie.year : ""}`);
    }
    return out.slice(0, 2);
  }

  function similar(movie, pool, count = 8) {
    const mv = vectorize(movie);
    return pool
      .filter((m) => m.id !== movie.id)
      .map((m) => ({ movie: m, sim: cosine(mv, vectorize(m)) }))
      .sort((a, b) => b.sim - a.sim)
      .slice(0, count)
      .map((x) => x.movie);
  }

  const api = { MOODS, vectorize, cosine, buildProfile, quality, moodFit,
                runtimeFit, score, mmr, reasons, similar, tokens };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.Recommender = api;
})(typeof window !== "undefined" ? window : globalThis);
