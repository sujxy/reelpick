// Run with: npm test   (node --test, no dependencies)
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../js/recommender.js");

const film = (over) => ({
  id: "tt0000001", title: "Test", year: 2010, rating: 8.0, runtime: 120,
  genres: ["Drama"], director: ["Someone"], cast: ["Actor One"],
  country: "United States", description: "A quiet story about family and home.",
  popularity: 50, ...over,
});

const inception = film({ id: "tt1375666", title: "Inception",
  genres: ["Sci-Fi", "Thriller"], director: ["Christopher Nolan"],
  description: "A thief steals secrets from dreams within dreams." });
const interstellar = film({ id: "tt0816692", title: "Interstellar",
  genres: ["Sci-Fi", "Drama"], director: ["Christopher Nolan"],
  description: "Explorers travel through a wormhole in space to save humanity." });
const romcom = film({ id: "tt0000002", title: "Love Actually-ish",
  genres: ["Romance", "Comedy"], director: ["Other Person"],
  description: "Couples fall in love at Christmas in London." });

test("similar films have higher cosine similarity than dissimilar ones", () => {
  const a = R.vectorize(inception);
  assert.ok(R.cosine(a, R.vectorize(interstellar)) >
            R.cosine(a, R.vectorize(romcom)));
});

test("taste profile ranks a Nolan sci-fi above a romcom for a Nolan fan", () => {
  const profile = R.buildProfile([{ movie: inception, weight: 1 }]);
  const ctx = { profile, hasProfile: true, mood: "any", maxRuntime: 0 };
  assert.ok(R.score(interstellar, ctx).score > R.score(romcom, ctx).score);
});

test("passing on a film pushes similar films down", () => {
  const loved = R.buildProfile([{ movie: inception, weight: 1 }]);
  const passed = R.buildProfile([
    { movie: inception, weight: 1 }, { movie: interstellar, weight: -0.85 }]);
  const ctx = (profile) => ({ profile, hasProfile: true, mood: "any", maxRuntime: 0 });
  const anotherNolan = film({ id: "tt0000003", genres: ["Sci-Fi"],
    director: ["Christopher Nolan"], description: "Dreams and time and space." });
  assert.ok(R.score(anotherNolan, ctx(passed)).score <
            R.score(anotherNolan, ctx(loved)).score);
});

test("quality prior shrinks obscure high ratings", () => {
  const obscure = film({ rating: 9.2, popularity: 0.1 });
  const beloved = film({ rating: 8.6, popularity: 400 });
  assert.ok(R.quality(beloved) > R.quality(obscure) - 0.15);
  assert.ok(R.quality(film({ rating: 5.5 })) < R.quality(film({ rating: 8.5 })));
});

test("mood fit rewards matching genres", () => {
  const horror = film({ genres: ["Horror"], description: "A haunted house." });
  assert.ok(R.moodFit(horror, "scared") > R.moodFit(horror, "date"));
  assert.equal(R.moodFit(horror, "any"), 0.5);
});

test("runtime fit penalises films longer than the time budget", () => {
  assert.equal(R.runtimeFit(film({ runtime: 90 }), 120), 1);
  assert.ok(R.runtimeFit(film({ runtime: 200 }), 120) < 0.2);
  assert.equal(R.runtimeFit(film({ runtime: 200 }), 0), 0.6);
});

test("MMR diversifies instead of returning near-duplicates", () => {
  const clones = Array.from({ length: 6 }, (_, i) => ({
    movie: film({ id: `tt100000${i}`, genres: ["Action"],
      director: ["Same Director"], description: "Explosions and car chases." }),
    score: 0.9 - i * 0.01,
  }));
  const different = { movie: romcom, score: 0.8 };
  const picked = R.mmr([...clones, different], 3);
  assert.ok(picked.some((p) => p.movie.id === romcom.id),
    "a diverse pick should make the list");
});

test("reasons explain a pick in human terms", () => {
  const reasons = R.reasons(interstellar,
    { liked: [inception], mood: "mindbend" });
  assert.ok(reasons.length >= 1);
  assert.match(reasons.join(" "), /Inception|Christopher Nolan|mind-bending/i);
});

test("match percentage stays in a friendly range", () => {
  const ctx = { profile: {}, hasProfile: false, mood: "any", maxRuntime: 0 };
  for (const m of [inception, romcom, film({ rating: 5.9, popularity: 0 })]) {
    const { match } = R.score(m, ctx);
    assert.ok(match >= 55 && match <= 99, `match ${match} out of range`);
  }
});

test("predicted rating is calibrated and ordered by match", () => {
  assert.ok(R.predictedRating({ match: 92 }) > R.predictedRating({ match: 70 }));
  assert.ok(R.predictedRating({ match: 99 }) <= 5);
  assert.ok(R.predictedRating({ match: 55 }) >= 2.5);
});

test("fun bio is deterministic and uses real metadata", () => {
  const bio = R.funBio(inception);
  assert.equal(bio, R.funBio(inception));
  assert.match(bio, /Christopher Nolan/);
  assert.ok(bio.length > 40);
});

test("deck mixes exploit and explore lanes without repeats", () => {
  const ctx = { profile: R.buildProfile([{ movie: inception, weight: 1 }]),
    hasProfile: true, mood: "any", maxRuntime: 0, liked: [inception] };
  const pool = [interstellar, romcom,
    film({ id: "tt0000010", title: "Horror One", genres: ["Horror"], rating: 7.9, popularity: 5 }),
    film({ id: "tt0000011", title: "Comedy One", genres: ["Comedy"], rating: 7.7, popularity: 8 }),
    film({ id: "tt0000012", title: "Crime One", genres: ["Crime"], rating: 8.4, popularity: 200 }),
    film({ id: "tt0000013", title: "Drama One", genres: ["Drama"], rating: 8.1, popularity: 20 }),
    film({ id: "tt0000014", title: "SciFi Two", genres: ["Sci-Fi"], director: ["Christopher Nolan"], rating: 8.6, popularity: 300 }),
    film({ id: "tt0000015", title: "Romance One", genres: ["Romance"], rating: 7.5, popularity: 3 }),
  ];
  const scored = pool.map((movie) => ({ movie, ...R.score(movie, ctx) }));
  const deck = R.buildDeck(scored, 8);
  assert.equal(deck.length, 8);
  assert.equal(new Set(deck.map((d) => d.movie.id)).size, 8);
  assert.ok(deck.some((d) => d.slot === "Top match"));
  assert.ok(deck.some((d) => d.slot === "Exploring your taste"));
  assert.ok(deck.every((d) => d.predicted >= 1 && d.predicted <= 5));
});

test("taste confidence grows with signals", () => {
  assert.equal(R.tasteConfidence([]), 0);
  const one = R.tasteConfidence([{ movie: inception, weight: 1 }]);
  const many = R.tasteConfidence([
    { movie: inception, weight: 1 }, { movie: romcom, weight: 1 },
    { movie: interstellar, weight: -0.85 },
    { movie: film({ genres: ["Horror", "Comedy"] }), weight: 0.55 },
  ]);
  assert.ok(many > one && many <= 100);
});

test("learning chips sign the features a swipe taught", () => {
  assert.deepEqual(R.learningChips(inception, 1).slice(0, 1), ["+ Sci-Fi"]);
  assert.match(R.learningChips(inception, -1).join(" "), /− Christopher Nolan/);
});

test("taste-setup genre preferences nudge cold-start picks", () => {
  const crime = film({ id: "tt0000020", genres: ["Crime"], rating: 8.0 });
  const romance = film({ id: "tt0000021", genres: ["Romance"], rating: 8.0 });
  const ctx = { profile: {}, hasProfile: false, mood: "any", maxRuntime: 0,
    prefGenres: ["Crime", "Drama"] };
  assert.ok(R.score(crime, ctx).score > R.score(romance, ctx).score);
});

test("reasons never explain a film by itself", () => {
  const reasons = R.reasons(inception,
    { liked: [inception], mood: "any" });
  assert.ok(!reasons.join(" ").includes("Because you loved Inception"),
    `self-referential reason leaked: ${reasons.join(" | ")}`);
  assert.ok(!reasons.join(" ").includes("More from Christopher Nolan"),
    `self director reason leaked: ${reasons.join(" | ")}`);
  // Another loved film still explains it.
  const withOther = R.reasons(inception,
    { liked: [inception, interstellar], mood: "any" });
  assert.match(withOther.join(" "), /Interstellar/);
});
