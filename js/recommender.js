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
    const { profile, hasProfile, mood = "any", maxRuntime = 0,
            prefGenres = [] } = ctx;
    const sim = hasProfile ? cosine(vectorize(movie), profile) : 0;
    const q = quality(movie);
    const mf = moodFit(movie, mood);
    const rf = runtimeFit(movie, maxRuntime);
    const pop = Math.min(1, Math.log10(1 + (movie.popularity || 0)) / 2.6);
    const novelty = q * (1 - pop); // hidden-gem signal

    // Explicit genre preferences from taste setup: a gentle nudge that
    // matters most before swipe history exists.
    const prefFit = prefGenres.length
      ? Math.min(1, (movie.genres || []).filter((g) => prefGenres.includes(g)).length / 1.5)
      : 0.5;
    let s;
    if (hasProfile) {
      s = 0.44 * sim + 0.21 * q + 0.16 * mf + 0.08 * rf + 0.06 * novelty + 0.05 * prefFit;
    } else {
      // Cold start: lean on quality + tonight's mood, still surface gems.
      s = 0.36 * q + 0.28 * mf + 0.11 * rf + 0.11 * novelty + 0.14 * prefFit;
    }
    const match = Math.round(55 + 44 / (1 + Math.exp(-(s - 0.42) * 7)));
    return { score: s, match: Math.min(99, match),
             parts: { sim, quality: q, mood: mf, runtime: rf, novelty, prefFit } };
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
    const { mood = "any" } = ctx;
    // Never explain a film by itself: a loved film in Watchlist/Seen
    // would otherwise read "Because you loved <its own title>".
    const liked = (ctx.liked || []).filter((m) => m.id !== movie.id);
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

  // Predicted personal rating (1–5 stars), calibrated from the match score.
  // Distinct from the crowd rating: this is "how much will *you* like it".
  function predictedRating(scoredItem) {
    const match = scoredItem?.match ?? 55;
    const stars = 2.8 + ((match - 55) / 44) * 2.0;
    return Math.round(Math.max(1, Math.min(5, stars)) * 10) / 10;
  }

  // A playful dating-profile bio, generated deterministically from the
  // film's real metadata. Same film, same bio, every time.
  const BIO_HOOKS = {
    "Sci-Fi": ["I'll bend time, question reality, and still text you back.",
               "Looking for someone who asks 'but what if?' at 2am.",
               "Emotionally available, temporally confusing."],
    Drama: ["I feel things deeply and I'm not afraid to show it.",
            "Here for a long, meaningful conversation — and maybe tears.",
            "Low drama in real life. All of it on screen."],
    Comedy: ["Will make you laugh in public. Sorry in advance.",
             "My love language is bits. Endless bits.",
             "Serious about not being serious."],
    Romance: ["Hopeless romantic, hopeful ending.",
              "I believe in meet-cutes and second chances.",
              "Swipe right if you still believe in love stories."],
    Thriller: ["I keep secrets. You'll spend two hours guessing them.",
               "Trust issues? Same. Let's work through them together.",
               "Every date with me ends in a twist."],
    Horror: ["I only come out at night. Bring a blanket to hide behind.",
             "Looking for someone brave. Or someone to scare.",
             "Red flags? Those are just my genre."],
    Action: ["Adrenaline is my cardio. Hope you can keep up.",
             "I solve problems with car chases. It's a whole thing.",
             "Zero small talk. Maximum explosions."],
    Crime: ["I know a guy. I always know a guy.",
            "Morally grey, cinematically gorgeous.",
            "Let's do something we'll both regret beautifully."],
    Animation: ["Drawn to you. Literally.",
                "Proof that growing up is optional.",
                "Colourful outside, surprisingly deep inside."],
    Adventure: ["Pack a bag. We're leaving in the first ten minutes.",
                "Maps are for other people. We have a quest.",
                "Home is nice, but have you tried a journey?"],
    Fantasy: ["I live in a world with dragons and I make it work.",
              "Magic is real here. So are the consequences.",
              "Looking for a fellowship, not just a date."],
    Mystery: ["Everyone's a suspect. Including me.",
              "I drop clues, not hints. Keep up.",
              "The truth is in here somewhere."],
    Biography: ["A true story, told like it matters. Because it did.",
                "Real life, but make it cinema.",
                "I come with receipts — this actually happened."],
    Family: ["Wholesome, warm, and safe to bring home.",
             "All ages welcome. Feelings guaranteed.",
             "The group-chat-approved choice."],
    History: ["Old soul. Literally centuries old.",
              "I dress in period clothing and mean it.",
              "History, but with better lighting."],
    War: ["Heavy heart, heavier themes. Not a casual date.",
          "I don't do small stakes.",
          "Brave faces, impossible choices."],
    Western: ["I ride in at sunset and say very little.",
              "Dust, honour, and one last showdown.",
              "A man of few words and excellent hats."],
    Documentary: ["Real people, real stakes, no script to hide behind.",
                  "I will change how you see something. Fair warning.",
                  "Truth is stranger than my dating profile."],
  };
  function hashCode(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }
  function funBio(movie) {
    // Pick the most distinctive genre for the hook, not just the first
    // listed — Andhadhun is filed under Comedy but it's a thriller at heart.
    const priority = ["Horror", "Thriller", "Mystery", "Crime", "Sci-Fi",
      "Animation", "Romance", "Comedy", "Action", "Fantasy", "Adventure",
      "Biography", "History", "War", "Western", "Documentary", "Family",
      "Drama"];
    const primary = priority.find((g) => (movie.genres || []).includes(g)) ||
      (movie.genres || [])[0] || "Drama";
    const hooks = BIO_HOOKS[primary] || BIO_HOOKS.Drama;
    const hook = hooks[hashCode(movie.title || "") % hooks.length];
    const bits = [];
    if (movie.director?.length) bits.push(`Directed by ${movie.director[0]}`);
    if (movie.cast?.length) bits.push(`starring ${movie.cast.slice(0, 2).join(" & ")}`);
    if (movie.runtime) {
      bits.push(movie.runtime <= 100 ? `a breezy ${movie.runtime} minutes`
        : movie.runtime >= 160 ? `a committed ${movie.runtime} minutes`
        : `${movie.runtime} minutes, no filler`);
    }
    if (movie.awards && /oscar|academy award/i.test(movie.awards)) {
      bits.push("and yes, I have Oscars");
    } else if ((movie.rating || 0) >= 8.5) {
      bits.push("critics adore me, ask anyone");
    }
    const cred = bits.length ? bits.join(", ") + "." : "";
    const firstSentence = (movie.description || "").split(/(?<=[.!?])\s/)[0] || "";
    return [hook, cred, firstSentence].filter(Boolean).join(" ");
  }

  // Build a swipe deck as an active-learning queue, not just a ranked list:
  // mostly exploitation (best predicted rating), deliberately mixed with
  // exploration (films whose verdict teaches the model the most), hidden
  // gems and wild cards. Each card is labelled with its slot, honestly.
  function buildDeck(scored, count = 24) {
    if (!scored.length) return [];
    const byScore = scored.slice().sort((a, b) => b.score - a.score);
    const exploreValue = (s) =>
      s.parts.quality * 0.5 + (1 - Math.abs(s.parts.sim)) * 0.3 +
      s.parts.novelty * 0.2;
    const lanes = {
      "Top match": byScore,
      "Exploring your taste": scored.slice()
        .sort((a, b) => exploreValue(b) - exploreValue(a)),
      "Hidden gem": scored.slice()
        .sort((a, b) => b.parts.novelty - a.parts.novelty),
      "Wild card": scored.filter((s) => s.parts.quality > 0.5)
        .sort((a, b) => a.parts.sim - b.parts.sim),
    };
    const pattern = ["Top match", "Top match", "Exploring your taste",
      "Top match", "Hidden gem", "Top match", "Exploring your taste",
      "Wild card"];
    const used = new Set();
    const deck = [];
    let guard = 0;
    while (deck.length < Math.min(count, scored.length) && guard++ < count * 8) {
      const slot = pattern[deck.length % pattern.length];
      const lane = lanes[slot].length ? lanes[slot] : byScore;
      // Prefer a card that doesn't repeat the previous director/genre.
      const prev = deck[deck.length - 1]?.movie;
      let pick = lane.find((s) => !used.has(s.movie.id) &&
        (!prev || ((s.movie.director || [])[0] !== (prev.director || [])[0] &&
                   (s.movie.genres || [])[0] !== (prev.genres || [])[0])));
      if (!pick) pick = lane.find((s) => !used.has(s.movie.id));
      if (!pick) pick = byScore.find((s) => !used.has(s.movie.id));
      if (!pick) break;
      used.add(pick.movie.id);
      deck.push({ ...pick, slot,
        predicted: predictedRating(pick) });
    }
    return deck;
  }

  // How well the model thinks it knows you, 0–100. Grows with the number
  // and strength of signals and the genre coverage behind them.
  function tasteConfidence(entries) {
    if (!entries.length) return 0;
    const strength = entries.reduce((a, e) => a + Math.abs(e.weight), 0);
    const genres = new Set();
    entries.forEach((e) => (e.movie.genres || []).forEach((g) => genres.add(g)));
    const signalPart = 1 - Math.exp(-strength / 6);
    const coveragePart = Math.min(1, genres.size / 8);
    return Math.round(100 * (0.75 * signalPart + 0.25 * coveragePart));
  }

  // What a swipe just taught the model, as +/- chips.
  function learningChips(movie, direction) {
    const sign = direction > 0 ? "+" : "−";
    const chips = (movie.genres || []).slice(0, 2).map((g) => `${sign} ${g}`);
    if (movie.director?.[0]) chips.push(`${sign} ${movie.director[0]}`);
    return chips;
  }

  const api = { MOODS, vectorize, cosine, buildProfile, quality, moodFit,
                runtimeFit, score, mmr, reasons, similar, tokens,
                predictedRating, funBio, buildDeck, tasteConfidence,
                learningChips };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.Recommender = api;
})(typeof window !== "undefined" ? window : globalThis);
