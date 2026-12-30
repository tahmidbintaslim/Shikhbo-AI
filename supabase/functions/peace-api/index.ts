// Peace AI search: Quran ayat and hadith by meaning, Bangla or English.
// Public and read-only. It returns stored texts with their references and
// never writes an answer or a ruling.
//
//   POST { "query": string, "kinds"?: ("quran"|"hadith")[], "limit"?: 1-10 }
//     -> { matches: Match[], notice: string, sources: {quran, hadith} }
//
// The texts live in Peace AI's own free Neon database (neon/peace.sql): one row per
// ayah or hadith, with Bangla and English in one vector. The Supabase copy
// (migrations 20261230060000 and 20261230140000) answers when Neon cannot.
// Embeddings come from the bangla-ai-engine Cloudflare Worker (bge-m3).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import postgres from "https://deno.land/x/postgresjs@v3.4.5/mod.js";
import { allFound, expand, terms } from "./terms.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });

const PER_MINUTE = 20; // per address
const PER_DAY = 5000; // whole site, keeps the free model quota for everyone
const MAX_QUERY = 500;
// Best scores: unrelated questions ("pizza recipe") mostly 0.38-0.49, real ones nearly all 0.53+.
// shortcut: one fixed cut-off for both languages, revisit with more eval questions.
const MIN_SCORE = 0.5;

const COLLECTIONS: Record<string, string> = {
  bukhari: "Sahih al-Bukhari",
  muslim: "Sahih Muslim",
  abudawud: "Sunan Abi Dawud",
  tirmidhi: "Jami at-Tirmidhi",
  nasai: "Sunan an-Nasa'i",
  ibnmajah: "Sunan Ibn Majah",
  malik: "Muwatta Malik",
  nawawi: "An-Nawawi's Forty Hadith",
  qudsi: "Forty Hadith Qudsi",
  dehlawi: "Forty Hadith of Shah Waliullah Dehlawi",
};

const NOTICE =
  "These are stored texts found by meaning, not a ruling. Hadith grades are shown only when the source gives one. For a ruling, ask a scholar.";
// Credit every response carries, so each app showing these texts can name them.
const SOURCES = {
  quran: {
    english: "Saheeh International",
    bengali: "Muhiuddin Khan",
    from: "Tanzil (https://tanzil.net/trans/), for non-commercial use",
  },
  hadith: { from: "hadith-api by Fawaz Ahmed (https://github.com/fawazahmed0/hadith-api), public domain" },
};

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};
const json = (body: unknown, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS, ...extra } });

let engine: { url: string; secret: string } | null = null;
let neon: ReturnType<typeof postgres> | null = null;
async function connect() {
  if (engine) return;
  const [row] = await sql`
    select url, secret, (select decrypted_secret from vault.decrypted_secrets where name = 'peace_neon_url') as neon
    from shikhbo.engine_config`;
  if (row.neon) neon = postgres(row.neon, { prepare: false, max: 1, connect_timeout: 5, idle_timeout: 60 });
  engine = { url: row.url, secret: row.secret };
}

async function embed(texts: string[]): Promise<number[][]> {
  const res = await fetch(`${engine!.url}/embed`, {
    method: "POST",
    headers: { authorization: `Bearer ${engine!.secret}`, "content-type": "application/json" },
    body: JSON.stringify({ texts }),
  });
  if (!res.ok) throw new Error(`engine ${res.status}`);
  return (await res.json()).vectors;
}
const vec = (v: number[]) => `[${v.join(",")}]`;

// Fixed-window counter in the shared shikhbo.rate_limit table.
async function allowed(key: string, limit: number, seconds: number): Promise<boolean> {
  const [row] = await sql`
    insert into shikhbo.rate_limit (key, window_start, hits)
    values (${key}, to_timestamp(floor(extract(epoch from now()) / ${seconds}) * ${seconds}), 1)
    on conflict (key, window_start) do update set hits = shikhbo.rate_limit.hits + 1
    returning hits`;
  return row.hits <= limit;
}

async function hashed(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

type Db = ReturnType<typeof postgres>;
// The found texts in order, with everything shown to people, in one round trip.
const rows = (db: Db, found: unknown) =>
  db`
    select m.id, m.kind, m.similarity, t.collection, t.number, t.book, t.in_book, t.grade,
      a.name_english, a.name_bengali,
      coalesce(a.arabic, t.arabic) as arabic, coalesce(a.english, t.english) as english,
      coalesce(a.bengali, t.bengali) as bengali
    from (select *, row_number() over () as place from ${found}) m
    join peace.texts t on t.id = m.id left join peace.ayahs a on a.id = m.id
    order by m.place`;

// Neon first. Its free month can run out, so any failure falls back to the Supabase copy.
async function find(found: (db: Db) => unknown) {
  if (neon) {
    try {
      return (await rows(neon, found(neon))).map(shown);
    } catch (err) {
      console.warn("[peace-api] Neon unavailable, using Supabase:", err instanceof Error ? err.message : err);
    }
  }
  return (await rows(sql, found(sql))).map(shown);
}

// deno-lint-ignore no-explicit-any
function shown(r: any) {
  const score = Math.round(r.similarity * 1000) / 1000;
  const texts = { arabic: r.arabic, english: r.english, bengali: r.bengali, grade: r.grade };
  if (r.kind === "quran") {
    const [, s, a] = r.id.split(":");
    return {
      id: r.id, kind: "quran", score,
      reference: `${r.name_english} ${s}:${a}`,
      referenceBengali: `${r.name_bengali ?? r.name_english} ${s}:${a}`,
      url: `https://quran.com/${s}/${a}`,
      ...texts,
    };
  }
  const name = COLLECTIONS[r.collection] ?? r.collection;
  return {
    id: r.id, kind: "hadith", score,
    reference: `${name} ${r.number}` + (r.book && r.in_book ? ` (book ${r.book}, hadith ${r.in_book})` : ""),
    collection: name,
    url: null, // numbering differs between sites, so no deep link is guessed
    ...texts,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }

  try {
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (!query || query.length > MAX_QUERY) return json({ error: `query must be 1-${MAX_QUERY} characters` }, 400);
    const kinds = Array.isArray(body.kinds) && body.kinds.length
      ? body.kinds.filter((k) => k === "quran" || k === "hadith") as string[]
      : ["quran", "hadith"];
    if (!kinds.length) return json({ error: "kinds must be quran and/or hadith" }, 400);
    const limit = Number.isInteger(body.limit) ? Math.min(Math.max(body.limit as number, 1), 10) : 5;

    const at = [performance.now()];
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
    if (!(await allowed(`peace:ip:${await hashed(ip)}`, PER_MINUTE, 60))) return json({ error: "rate_limited" }, 429);
    if (!(await allowed("peace:daily", PER_DAY, 86_400))) return json({ error: "daily_limit" }, 429);

    const asked = expand(query);
    const words = terms(asked);
    await connect();
    // Connect to Neon, and wake it if it sleeps, while the embedding is made. A failure shows up in find().
    if (neon) neon`select 1`.catch(() => {});
    at.push(performance.now());
    let vector: string | null = null;
    try {
      vector = vec((await embed([asked]))[0]);
    } catch (err) {
      // The free model quota can run out for the day: fall back to shared-word
      // search so the API keeps answering.
      console.warn("[peace-api] embedding unavailable, word search only:", err instanceof Error ? err.message : err);
    }
    at.push(performance.now());
    let matches = await find((db) =>
      vector
        ? db`peace.search_texts(${vector}::extensions.halfvec, ${words}::text[], ${kinds}::text[], ${limit})`
        : db`(select id, kind, 0::float as similarity from peace.search_words(${words}::text[], ${kinds}::text[], ${limit})) w`
    );
    at.push(performance.now());
    // Judged on the closest text: a right one found by its words can score a little lower.
    // One word alone ("তালাক") also scores lower, so texts holding every word asked for count too.
    if (vector && !matches.some((m) => m.score >= MIN_SCORE)) {
      const texts = matches.map((m) => `${m.bengali ?? ""} ${m.english ?? ""}`);
      if (!allFound(query, texts)) matches = [];
    }
    const timing = ["limits", "embed", "search"].map((step, i) => `${step};dur=${Math.round(at[i + 1] - at[i])}`);
    return json({ matches, notice: NOTICE, sources: SOURCES }, 200, { "server-timing": timing.join(", ") });
  } catch (error) {
    console.error("[peace-api]", error instanceof Error ? error.message : error);
    return json({ error: "search unavailable" }, 503);
  }
});
