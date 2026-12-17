// Builds data/seed.js — a small, recognisable starter catalogue so ReelPick
// works instantly (and offline) before any live catalogue loads.
//
// Data source: Cinemeta, Stremio's official open addon endpoint.
// No API key, no account: https://v3-cinemeta.strem.io/manifest.json
// Run: node scripts/build-seed.mjs
import { writeFile } from "node:fs/promises";

const BASE = "https://v3-cinemeta.strem.io";

// A deliberately mixed shelf: blockbusters, classics, world cinema and
// Indian cinema across decades, so the taste trainer has something for
// everyone to love (or pass on).
const CURATED = [
  ["Inception", 2010], ["Interstellar", 2014], ["The Dark Knight", 2008],
  ["Pulp Fiction", 1994], ["The Shawshank Redemption", 1994], ["Parasite", 2019],
  ["Spirited Away", 2001], ["Whiplash", 2014], ["La La Land", 2016],
  ["Mad Max: Fury Road", 2015], ["Dune", 2021], ["Spider-Man: Into the Spider-Verse", 2018],
  ["Get Out", 2017], ["Gone Girl", 2014], ["Shutter Island", 2010],
  ["The Prestige", 2006], ["Oldboy", 2003], ["Amélie", 2001],
  ["Coco", 2017], ["Inside Out", 2015], ["Forrest Gump", 1994],
  ["Titanic", 1997], ["Avengers: Endgame", 2019], ["John Wick: Chapter 4", 2023],
  ["Top Gun: Maverick", 2022], ["Everything Everywhere All at Once", 2022],
  ["Oppenheimer", 2023], ["Joker", 2019], ["Seven", 1995],
  ["Fight Club", 1999], ["The Matrix", 1999],
  ["The Lord of the Rings: The Fellowship of the Ring", 2001],
  ["Star Wars: Episode V - The Empire Strikes Back", 1980],
  ["Alien", 1979], ["Blade Runner 2049", 2017], ["Arrival", 2016],
  ["Her", 2013], ["Eternal Sunshine of the Spotless Mind", 2004],
  ["Before Sunrise", 1995], ["The Grand Budapest Hotel", 2014],
  ["Knives Out", 2019], ["Superbad", 2007], ["The Hangover", 2009],
  ["3 Idiots", 2009], ["Dangal", 2016], ["Zindagi Na Milegi Dobara", 2011],
  ["Dil Chahta Hai", 2001], ["Gangs of Wasseypur", 2012], ["Andhadhun", 2018],
  ["Tumbbad", 2018], ["Lagaan: Once Upon a Time in India", 2001],
  ["Sholay", 1975], ["Anand", 1971], ["Pather Panchali", 1955],
  ["RRR", 2022], ["12th Fail", 2023], ["Manjummel Boys", 2024],
  ["Lost Ladies", 2023], ["City of God", 2002], ["A Separation", 2011],
  ["Your Name.", 2016], ["Train to Busan", 2016], ["Memories of Murder", 2003],
  ["The Handmaiden", 2016], ["In the Mood for Love", 2000],
  ["Chungking Express", 1994], ["Seven Samurai", 1954], ["2001: A Space Odyssey", 1968],
  ["Casablanca", 1942], ["The Godfather", 1972], ["GoodFellas", 1990],
  ["Taxi Driver", 1976], ["The Shining", 1980], ["Psycho", 1960],
  ["Moonlight", 2016], ["Lady Bird", 2017], ["Hereditary", 2018],
  ["A Quiet Place", 2018], ["Pan's Labyrinth", 2006], ["Children of Men", 2006],
  ["There Will Be Blood", 2007], ["No Country for Old Men", 2007],
  ["Mulholland Drive", 2001], ["Lost in Translation", 2003],
  ["The Social Network", 2010], ["Moneyball", 2011], ["Spotlight", 2015],
  ["Poor Things", 2023], ["Past Lives", 2023], ["The Holdovers", 2023],
  ["Barbie", 2023], ["The Batman", 2022], ["Soul", 2020],
  ["Paddington 2", 2017], ["Portrait of a Lady on Fire", 2019],
  ["Drive My Car", 2021], ["The Worst Person in the World", 2021],
  ["Kantara", 2022], ["Premalu", 2024], ["Maharaja", 2024],
  ["Stree", 2018], ["Barfi!", 2012], ["Queen", 2013],
  ["Like Stars on Earth", 2007], ["Swades", 2004], ["Rockstar", 2011],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();

async function getJson(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": "ReelPick seed builder (personal open-source project)" },
      });
      if (res.ok) return await res.json();
      if (res.status !== 403 && res.status !== 429) return null;
    } catch { /* retry */ }
    await sleep(1200 * (i + 1));
  }
  return null;
}

function slim(m) {
  const year = parseInt(m.year || m.releaseInfo, 10) || null;
  const runtime = parseInt(m.runtime, 10) || null;
  return {
    id: m.imdb_id || m.id,
    title: m.name,
    year,
    rating: parseFloat(m.imdbRating) || null,
    runtime,
    genres: m.genres || m.genre || [],
    director: m.director || [],
    cast: (m.cast || []).slice(0, 4),
    country: m.country || "",
    description: m.description || "",
    poster: m.poster || "",
    background: m.background || "",
    popularity: m.popularities?.moviedb ?? m.popularity ?? 0,
    trailer: m.trailers?.[0]?.source || null,
    awards: m.awards || "",
  };
}

const out = [];
const missing = [];
for (const [title, year] of CURATED) {
  const search = await getJson(
    `${BASE}/catalog/movie/top/search=${encodeURIComponent(title)}.json`);
  const metas = search?.metas || [];
  const hit =
    metas.find((m) => norm(m.name) === norm(title) &&
      Math.abs((parseInt(m.releaseInfo, 10) || 0) - year) <= 1) ||
    metas.find((m) => norm(m.name) === norm(title));
  if (!hit) { missing.push(title); console.log("miss", title); await sleep(250); continue; }
  const detail = await getJson(`${BASE}/meta/movie/${hit.id}.json`);
  if (!detail?.meta) { missing.push(title); console.log("no meta", title); continue; }
  out.push(slim(detail.meta));
  console.log("ok", out.length, title);
  await sleep(250);
}

const banner =
  "// Generated by scripts/build-seed.mjs from Cinemeta (Stremio's official\n" +
  "// open addon). Do not edit by hand — re-run the script instead.\n";
await writeFile(new URL("../data/seed.js", import.meta.url),
  `${banner}window.SEED_MOVIES = ${JSON.stringify(out, null, 1)};\n`);
console.log(`\nWrote ${out.length} films. Missing: ${missing.join(", ") || "none"}`);
