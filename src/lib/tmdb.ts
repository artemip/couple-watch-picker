import type { ProviderKind } from "@/lib/types";

const BASE = "https://api.themoviedb.org/3";
const KEY = process.env.TMDB_API_KEY;

export const POSTER_BASE = "https://image.tmdb.org/t/p/w500";

function url(path: string, params: Record<string, string> = {}) {
  const u = new URL(`${BASE}${path}`);
  u.searchParams.set("api_key", KEY!);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

async function get<T>(path: string, params?: Record<string, string>): Promise<T> {
  const res = await fetch(url(path, params), { next: { revalidate: 3600 } });
  if (!res.ok) throw new Error(`TMDB ${res.status}: ${path}`);
  return res.json() as T;
}

interface TmdbVideo {
  key: string;
  site: string;
  type: string;
  official: boolean;
  published_at?: string;
}

export async function getTrailerKey(type: "movie" | "tv", id: number): Promise<string | null> {
  const data = await get<{ results: TmdbVideo[] }>(`/${type}/${id}/videos`);
  return pickTrailerKey(data.results);
}

export function pickTrailerKey(videos: TmdbVideo[] | undefined): string | null {
  const youtube = (videos ?? []).filter((v) => v.site === "YouTube");
  if (youtube.length === 0) return null;
  const trailers = youtube.filter((v) => v.type === "Trailer");
  const teasers = youtube.filter((v) => v.type === "Teaser");
  const pool = trailers.length > 0 ? trailers : teasers.length > 0 ? teasers : youtube;
  const official = pool.find((v) => v.official);
  return (official ?? pool[0]).key;
}

interface ProviderEntry { provider_name: string; display_priority?: number }

interface WatchProvidersBlock {
  results: Record<string, {
    link?: string;
    flatrate?: ProviderEntry[];
    free?: ProviderEntry[];
    ads?: ProviderEntry[];
    rent?: ProviderEntry[];
    buy?: ProviderEntry[];
  }>;
}

export interface TmdbMovie {
  id: number;
  title: string;
  release_date: string;
  overview: string;
  poster_path: string | null;
  genres?: { id: number; name: string }[];
  runtime?: number;
  popularity: number;
  vote_average: number;
  vote_count: number;
  credits?: {
    cast: { name: string; order: number }[];
    crew: { name: string; job: string }[];
  };
  "watch/providers"?: WatchProvidersBlock;
  videos?: { results: TmdbVideo[] };
}

export interface TmdbTv {
  id: number;
  name: string;
  first_air_date: string;
  overview: string;
  poster_path: string | null;
  created_by?: { name: string }[];
  genres?: { id: number; name: string }[];
  episode_run_time?: number[];
  popularity: number;
  vote_average: number;
  vote_count: number;
  credits?: {
    cast: { name: string; order: number }[];
    crew: { name: string; job: string }[];
  };
  "watch/providers"?: WatchProvidersBlock;
  videos?: { results: TmdbVideo[] };
}

export interface TmdbSearchResult {
  id: number;
  media_type: "movie" | "tv" | "person";
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  overview: string;
  poster_path: string | null;
  popularity: number;
}

export async function searchMulti(query: string) {
  const data = await get<{ results: TmdbSearchResult[] }>("/search/multi", {
    query,
    include_adult: "false",
  });
  return data.results.filter((r) => r.media_type === "movie" || r.media_type === "tv");
}

function normTitle(t: string) {
  return t.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Resolve a title name (as an LLM wrote it) to a TMDB id. Uses the typed
 * search endpoints with a year filter, which match far more reliably than
 * putting the year into a /search/multi query string.
 */
export async function findTitle(
  name: string,
  type: "movie" | "tv",
  year?: number | null,
): Promise<{ id: number; type: "movie" | "tv" } | null> {
  const yearParam = type === "movie" ? "year" : "first_air_date_year";
  const attempts: Record<string, string>[] = [];
  if (year) attempts.push({ query: name, [yearParam]: String(year) });
  attempts.push({ query: name });

  const want = normTitle(name);
  for (const params of attempts) {
    const data = await get<{ results: TmdbSearchResult[] }>(`/search/${type}`, { ...params, include_adult: "false" });
    const results = data.results ?? [];
    if (results.length === 0) continue;
    const exact = results.find((r) => normTitle(r.title ?? r.name ?? "") === want);
    const nearYear = year
      ? results.find((r) => {
          const d = r.release_date || r.first_air_date;
          return d && Math.abs(parseInt(d.slice(0, 4)) - year) <= 1;
        })
      : undefined;
    const hit = exact ?? nearYear ?? results[0];
    return { id: hit.id, type };
  }

  // Last resort: the model may have the type wrong.
  const multi = await searchMulti(name);
  const hit = multi.find((r) => normTitle(r.title ?? r.name ?? "") === want) ?? multi[0];
  return hit ? { id: hit.id, type: hit.media_type as "movie" | "tv" } : null;
}

export async function getMovie(tmdbId: number): Promise<TmdbMovie> {
  return get<TmdbMovie>(`/movie/${tmdbId}`, {
    append_to_response: "credits,watch/providers,videos",
  });
}

export async function getTv(tmdbId: number): Promise<TmdbTv> {
  return get<TmdbTv>(`/tv/${tmdbId}`, {
    append_to_response: "credits,watch/providers,videos",
  });
}

export function normalizeMovie(m: TmdbMovie) {
  return {
    tmdbId: m.id,
    type: "movie" as const,
    title: m.title,
    year: m.release_date ? parseInt(m.release_date.slice(0, 4)) : null,
    posterPath: m.poster_path,
    genres: m.genres?.map((g) => g.name) ?? [],
    runtime: m.runtime ?? null,
    summary: m.overview,
    cast: m.credits?.cast.slice(0, 10).map((c) => c.name) ?? [],
    directors: m.credits?.crew.filter((c) => c.job === "Director").map((c) => c.name) ?? [],
    popularity: m.popularity,
  };
}

export function normalizeTv(t: TmdbTv) {
  const creators = t.created_by?.map((person) => person.name) ?? [];

  return {
    tmdbId: t.id,
    type: "tv" as const,
    title: t.name,
    year: t.first_air_date ? parseInt(t.first_air_date.slice(0, 4)) : null,
    posterPath: t.poster_path,
    genres: t.genres?.map((g) => g.name) ?? [],
    runtime: t.episode_run_time?.[0] ?? null,
    summary: t.overview,
    cast: t.credits?.cast.slice(0, 10).map((c) => c.name) ?? [],
    directors: creators.length > 0
      ? creators
      : t.credits?.crew.filter((c) => c.job === "Executive Producer").map((c) => c.name) ?? [],
    popularity: t.popularity,
  };
}

export interface WatchOptions {
  /** Provider names for the best available kind, best first. */
  providers: string[];
  /** Which kind `providers` lists: subscription first, then free/ads, then rent, then buy. */
  providerKind: ProviderKind | null;
  /** TMDB's "where to watch" page for the title (JustWatch data). */
  watchUrl: string | null;
}

function names(list: ProviderEntry[] | undefined) {
  if (!list?.length) return [];
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => (a.display_priority ?? 99) - (b.display_priority ?? 99))
    .map((p) => p.provider_name)
    // Drop "X Amazon Channel" / "X with Ads" duplicates of a provider already listed.
    .filter((n) => {
      const base = n.replace(/ (Amazon Channel|Apple TV Channel|Roku Premium Channel|with Ads|Standard with Ads|Basic with Ads)$/i, "");
      if (seen.has(base)) return false;
      seen.add(base);
      return true;
    });
}

export function watchOptions(data: TmdbMovie | TmdbTv, region = "US"): WatchOptions {
  const r = data["watch/providers"]?.results?.[region];
  const watchUrl = r?.link ?? null;
  const tiers: [ProviderKind, ProviderEntry[] | undefined][] = [
    ["stream", r?.flatrate],
    ["free", [...(r?.free ?? []), ...(r?.ads ?? [])]],
    ["rent", r?.rent],
    ["buy", r?.buy],
  ];
  for (const [kind, list] of tiers) {
    const n = names(list);
    if (n.length > 0) return { providers: n, providerKind: kind, watchUrl };
  }
  return { providers: [], providerKind: null, watchUrl };
}

export function watchProviders(data: TmdbMovie | TmdbTv, region = "US"): string[] {
  return watchOptions(data, region).providers;
}

export function watchProviderLink(data: TmdbMovie | TmdbTv, region = "US"): string | null {
  return watchOptions(data, region).watchUrl;
}

export interface TmdbListItem {
  id: number;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  genre_ids?: number[];
  vote_average: number;
  vote_count: number;
  popularity: number;
  adult?: boolean;
  original_language?: string;
}

/** TMDB's "people who liked this also liked" list for a title (first page, ~20 items). */
export async function getRecommendations(type: "movie" | "tv", id: number): Promise<TmdbListItem[]> {
  const data = await get<{ results: TmdbListItem[] }>(`/${type}/${id}/recommendations`);
  return (data.results ?? []).filter((r) => !r.adult);
}

let genreCache: Promise<Map<number, string>> | null = null;

/** Movie and TV genre id → name (cached for the life of the server instance). */
export function genreNames(): Promise<Map<number, string>> {
  genreCache ??= Promise.all([
    get<{ genres: { id: number; name: string }[] }>("/genre/movie/list"),
    get<{ genres: { id: number; name: string }[] }>("/genre/tv/list"),
  ])
    .then(([m, t]) => new Map([...m.genres, ...t.genres].map((g) => [g.id, g.name])))
    .catch((err) => {
      genreCache = null;
      throw err;
    });
  return genreCache;
}
