import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { anthropic } from "@/lib/anthropic";
import {
  findTitle,
  genreNames,
  getMovie,
  getRecommendations,
  getTv,
  normalizeMovie,
  normalizeTv,
  pickTrailerKey,
  watchOptions,
  type TmdbListItem,
  type TmdbMovie,
  type TmdbTv,
} from "@/lib/tmdb";
import {
  buildPrompt,
  qualityScore,
  tasteProfile,
  type PromptDiscoveryItem,
  type PromptWatchlistItem,
  type RatedTitle,
} from "@/lib/recommend-prompt";
import {
  sessionContext,
  TIME_LIMIT_MIN,
  type MediaType,
  type PersonPrefs,
  type Recommendation,
  type RecommendationFailureReason,
  type RecommendEvent,
  type RecommendSlot,
  type TimeBudget,
  type TitleData,
  type TonightContext,
} from "@/lib/types";

export const maxDuration = 60;

const MODEL = "claude-sonnet-5-5";
const PICK_COUNT = 3;
/** Picks asked of the model; the extras are backups for titles the filters reject. */
const LINE_COUNT = 5;
/** How long to wait for TMDB data before prompting without it. */
const TMDB_BUDGET_MS = 1500;
const TMDB_CONCURRENCY = 16;
const SEED_COUNT = 10;
const DISCOVERY_LIMIT = 40;

const SLOTS: RecommendSlot[] = ["safe", "artem", "alexa", "couple", "wildcard"];

interface RecommendationRequest extends TonightContext {
  failureReason?: RecommendationFailureReason;
  /** Titles rejected earlier in this picking session ("Not tonight", "Already watched"). */
  excludeTmdbIds?: number[];
  /** Titles shown in recent sessions on this device, to keep suggestions fresh. */
  recentTmdbIds?: number[];
  recentTitles?: string[];
  /** Two-phone mode: build the context from this session's answers and save picks to it. */
  sessionCode?: string;
}

interface ParsedPick {
  slot: RecommendSlot;
  source: "watchlist" | "candidate" | "other";
  handle?: string;
  title?: string;
  year?: number;
  type?: "movie" | "tv";
  whyTonight: string;
  whyMiss: string;
  artemFit: Recommendation["artemFit"];
  alexaFit: Recommendation["alexaFit"];
  watchTogether: boolean;
}

type PickMetadata = Pick<
  Recommendation,
  "providers" | "providerKind" | "watchUrl" | "trailerKey" | "tmdbRating" | "tmdbRatingCount"
>;

const EMPTY_METADATA: PickMetadata = {
  providers: [],
  providerKind: null,
  watchUrl: null,
  trailerKey: null,
  tmdbRating: null,
  tmdbRatingCount: 0,
};

function metadataFrom(raw: TmdbMovie | TmdbTv): PickMetadata {
  return {
    ...watchOptions(raw),
    trailerKey: pickTrailerKey(raw.videos?.results),
    tmdbRating: raw.vote_count > 0 ? raw.vote_average : null,
    tmdbRatingCount: raw.vote_count,
  };
}

function fetchRaw(type: string, tmdbId: number) {
  return type === "movie" ? getMovie(tmdbId) : getTv(tmdbId);
}

/** Run async jobs with a concurrency cap. Returns one promise per item, in order. */
function pooled<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R>[] {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    active--;
    queue.shift()?.();
  };
  return items.map(
    (item) =>
      new Promise<R>((resolve, reject) => {
        const run = () => {
          active++;
          fn(item).then(resolve, reject).finally(next);
        };
        if (active < limit) run();
        else queue.push(run);
      }),
  );
}

const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]);

function toTitleData(t: TitleData): TitleData {
  return {
    id: t.id,
    tmdbId: t.tmdbId,
    type: t.type,
    title: t.title,
    year: t.year,
    posterPath: t.posterPath,
    genres: t.genres,
    runtime: t.runtime,
    summary: t.summary,
    cast: t.cast,
    directors: t.directors,
    popularity: t.popularity,
  };
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v));

export async function POST(req: NextRequest) {
  const body = (await req.json()) as RecommendationRequest;
  let ctx: RecommendationRequest = body;
  let sessionId: string | null = null;

  if (body.sessionCode) {
    const code = String(body.sessionCode).trim().toUpperCase();
    const s = await prisma.watchSession.findUnique({ where: { code } });
    if (!s || s.expiresAt < new Date()) return NextResponse.json({ error: "This session has expired." }, { status: 404 });
    if (!s.artem || !s.alexa) return NextResponse.json({ error: "Waiting for both answers." }, { status: 409 });
    // Only one phone generates; the other polls the session for the picks.
    const claimed = await prisma.watchSession.updateMany({
      where: { id: s.id, status: { in: ["waiting", "error"] } },
      data: { status: "generating", picks: [] },
    });
    if (claimed.count === 0) return NextResponse.json({ error: "Already generating." }, { status: 409 });
    sessionId = s.id;
    ctx = {
      ...sessionContext({
        mediaType: s.mediaType as MediaType,
        time: s.time as TimeBudget,
        artem: s.artem as unknown as PersonPrefs,
        alexa: s.alexa as unknown as PersonPrefs,
      }),
      recentTmdbIds: body.recentTmdbIds,
      recentTitles: body.recentTitles,
    };
  }

  const time: TimeBudget = ctx.time ?? "any";
  const mediaType: MediaType = time === "episode" ? "tv" : ctx.mediaType ?? "any";
  const minuteLimit = TIME_LIMIT_MIN[time];
  ctx = { ...ctx, mediaType, time };

  const [entries, ratingRows, history] = await Promise.all([
    prisma.watchlistEntry.findMany({
      where: { status: "active" },
      include: { title: true },
      orderBy: { addedAt: "desc" },
      take: 120,
    }),
    prisma.rating.findMany({
      include: { title: { select: { tmdbId: true, title: true, year: true, genres: true, type: true } } },
      orderBy: { updatedAt: "desc" },
      take: 400,
    }),
    prisma.watchHistory.findMany({
      select: { title: { select: { tmdbId: true, title: true } } },
      orderBy: { watchedAt: "desc" },
      take: 400,
    }),
  ]);
  const ratings: RatedTitle[] = ratingRows;

  // ── Exclusions ────────────────────────────────────────────────────────────
  const sessionExcluded = new Set(
    (Array.isArray(ctx.excludeTmdbIds) ? ctx.excludeTmdbIds : []).filter((id) => Number.isInteger(id) && id > 0).slice(0, 100),
  );
  const watched = new Map<number, string>();
  for (const r of ratingRows) watched.set(r.title.tmdbId, r.title.title);
  for (const h of history) watched.set(h.title.tmdbId, h.title.title);
  // Shown on recent nights: enforced here, because the model ignores a soft "avoid" too often.
  const recentIds = new Set(
    (Array.isArray(ctx.recentTmdbIds) ? ctx.recentTmdbIds : []).filter((id) => Number.isInteger(id)).slice(0, 60),
  );
  const recentTitles = (Array.isArray(ctx.recentTitles) ? ctx.recentTitles : [])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.slice(0, 100))
    .slice(0, 60);
  const hardExcluded = (tmdbId: number) => sessionExcluded.has(tmdbId) || watched.has(tmdbId);
  const typeOk = (type: string) => mediaType === "any" || type === mediaType;
  const fitsTime = (type: string, runtime: number | null) => !minuteLimit || type !== "movie" || runtime === null || runtime <= minuteLimit;

  let pool = entries.filter((e) => !hardExcluded(e.title.tmdbId) && typeOk(e.title.type) && fitsTime(e.title.type, e.title.runtime));
  const fresh = pool.filter((e) => !recentIds.has(e.title.tmdbId));
  // Small watchlist: let recent titles back in rather than leave too little to choose from.
  if (fresh.length >= 8) pool = fresh;
  const watchlistIds = new Set(entries.map((e) => e.title.tmdbId));
  const isExcluded = (tmdbId: number) =>
    hardExcluded(tmdbId) || (recentIds.has(tmdbId) && !pool.some((e) => e.title.tmdbId === tmdbId));

  // ── TMDB lookups (watchlist details + candidates), in parallel ─────────────
  const settled = new Map<string, PickMetadata>();
  const metaJobs = pooled(pool, TMDB_CONCURRENCY, async ({ title }) => {
    try {
      const meta = metadataFrom(await fetchRaw(title.type, title.tmdbId));
      settled.set(title.id, meta);
      return meta;
    } catch {
      return EMPTY_METADATA;
    }
  });
  const metaPromises = new Map(pool.map((e, i) => [e.title.id, metaJobs[i]]));

  const seeds = pickSeeds(ratingRows, ctx.watchWith, mediaType);
  const discoveriesPromise = buildDiscoveries(seeds, {
    exclude: (id) => isExcluded(id) || watchlistIds.has(id),
    typeOk,
    minuteLimit,
  });

  const [discoveries] = await Promise.all([
    within(discoveriesPromise, TMDB_BUDGET_MS + 1000).then((d) => d ?? []),
    within(Promise.allSettled(metaJobs), TMDB_BUDGET_MS),
  ]);

  // Watchlist best-rated first; short handles ("W1") because the model miscopies database ids.
  const watchlistSorted = [...pool].sort((a, b) => {
    const ma = settled.get(a.title.id);
    const mb = settled.get(b.title.id);
    return qualityScore(mb?.tmdbRating ?? null, mb?.tmdbRatingCount ?? 0) - qualityScore(ma?.tmdbRating ?? null, ma?.tmdbRatingCount ?? 0);
  });
  const byHandle = new Map(watchlistSorted.map((e, i) => [`W${i + 1}`, e.title]));
  const promptWatchlist: PromptWatchlistItem[] = watchlistSorted.map((e, i) => ({
    handle: `W${i + 1}`,
    title: e.title.title,
    year: e.title.year,
    type: e.title.type,
    genres: e.title.genres,
    runtime: e.title.runtime,
    rating: settled.get(e.title.id)?.tmdbRating ?? null,
    votes: settled.get(e.title.id)?.tmdbRatingCount ?? 0,
  }));
  const byCandidate = new Map(discoveries.map((d) => [d.handle, d]));

  const prompt = buildPrompt({
    ctx,
    failureReason: ctx.failureReason,
    taste: tasteProfile(ratings),
    watchlist: promptWatchlist,
    discoveries,
    watchedTitles: [...watched.values()],
    recentTitles,
    lineCount: LINE_COUNT,
  });

  // ── Stream picks ──────────────────────────────────────────────────────────
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let clientGone = false;
      // If the phone disconnects, keep going: in two-phone mode the picks still get saved for the other phone.
      const send = (event: RecommendEvent) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          clientGone = true;
        }
      };

      const usedTmdbIds = new Set<number>();
      const emittedPicks: Recommendation[] = [];
      const inFlight: Promise<void>[] = [];
      // Session writes run one at a time so the other phone sees picks in order.
      let sessionWrites = Promise.resolve();
      const saveSession = (data: { picks?: Recommendation[]; status?: string }) => {
        if (!sessionId) return;
        const id = sessionId;
        sessionWrites = sessionWrites
          .then(() => prisma.watchSession.update({ where: { id }, data: { ...data, picks: data.picks ? json(data.picks) : undefined } }))
          .then(() => undefined)
          .catch((err) => console.error("session write failed", err));
      };

      async function fromTmdb(id: number, type: "movie" | "tv", base: Omit<Recommendation, "titleId" | "title" | keyof PickMetadata>) {
        if (isExcluded(id) || usedTmdbIds.has(id) || !typeOk(type)) return null;
        usedTmdbIds.add(id);
        const saved = entries.find((e) => e.title.tmdbId === id && pool.includes(e))?.title;
        if (saved) {
          const meta = (await metaPromises.get(saved.id)) ?? EMPTY_METADATA;
          return { ...base, titleId: saved.id, title: toTitleData(saved), ...meta };
        }
        if (watchlistIds.has(id)) return null; // on the watchlist but filtered out above
        const raw = await fetchRaw(type, id);
        const full = type === "movie" ? normalizeMovie(raw as TmdbMovie) : normalizeTv(raw as TmdbTv);
        if (!fitsTime(type, full.runtime)) return null;
        const title: TitleData = { id: `discovery-${id}`, ...full };
        return { ...base, titleId: title.id, title, ...metadataFrom(raw) };
      }

      async function resolvePick(p: ParsedPick): Promise<Recommendation | null> {
        if (!SLOTS.includes(p.slot)) return null;
        const base = {
          slot: p.slot,
          whyTonight: p.whyTonight,
          whyMiss: p.whyMiss,
          artemFit: p.artemFit,
          alexaFit: p.alexaFit,
          watchTogether: p.watchTogether,
        };
        const handle = p.handle?.trim().toUpperCase();

        if (p.source === "watchlist" && handle) {
          const title = byHandle.get(handle);
          if (!title || usedTmdbIds.has(title.tmdbId)) return null;
          usedTmdbIds.add(title.tmdbId);
          const meta = (await metaPromises.get(title.id)) ?? EMPTY_METADATA;
          return { ...base, titleId: title.id, title: toTitleData(title), ...meta };
        }
        if (p.source === "candidate" && handle) {
          const c = byCandidate.get(handle);
          return c ? fromTmdb(c.tmdbId, c.type, base) : null;
        }
        if (p.source === "other" && p.title) {
          const found = await findTitle(p.title, p.type ?? (mediaType === "tv" ? "tv" : "movie"), p.year);
          return found ? fromTmdb(found.id, found.type, base) : null;
        }
        return null;
      }

      // No thinking: an offline check against their ratings showed no gain from it,
      // and it adds 2-4s (7s at default effort) before the first pick.
      const claude = anthropic.messages.stream({
        model: MODEL,
        max_tokens: 2500,
        thinking: { type: "between_tools" },
        output_config: { effort: "medium" },
        messages: [{ role: "user", content: prompt }],
      } as unknown as Parameters<typeof anthropic.messages.stream>[0]);

      function handleLine(line: string) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) return;
        let parsed: ParsedPick;
        try {
          parsed = JSON.parse(trimmed) as ParsedPick;
        } catch {
          return;
        }
        inFlight.push(
          resolvePick(parsed)
            .then((pick) => {
              if (!pick || emittedPicks.length >= PICK_COUNT) return;
              emittedPicks.push(pick);
              send({ type: "pick", pick });
              saveSession({ picks: emittedPicks });
              // Got enough: stop paying for (and waiting on) the backup lines.
              if (emittedPicks.length >= PICK_COUNT) claude.abort();
            })
            .catch((err) => console.error("pick resolve failed", err)),
        );
      }

      try {
        let buffer = "";
        claude.on("text", (delta) => {
          buffer += delta;
          let nl: number;
          while ((nl = buffer.indexOf("\n")) >= 0) {
            handleLine(buffer.slice(0, nl));
            buffer = buffer.slice(nl + 1);
          }
        });
        try {
          await claude.finalMessage();
        } catch (err) {
          // abort() after enough picks lands here; anything else is a real failure.
          if (emittedPicks.length < PICK_COUNT && !claude.aborted) throw err;
        }
        handleLine(buffer);
        await Promise.allSettled(inFlight);
        saveSession({ status: emittedPicks.length ? "ready" : "error" });
        send({ type: "done", count: emittedPicks.length });
      } catch (err) {
        console.error(err);
        const message = err instanceof Error ? err.message : "Unknown error";
        saveSession({ status: emittedPicks.length ? "ready" : "error" });
        if (emittedPicks.length === 0) send({ type: "error", error: `Recommendation failed: ${message}` });
        else send({ type: "done", count: emittedPicks.length });
      } finally {
        await sessionWrites;
        try {
          controller.close();
        } catch {
          // already closed by a disconnect
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}

interface SeedRow {
  person: string;
  score: number | null;
  title: { tmdbId: number; title: string; type: string };
}

/**
 * Titles to find "more like this" for: ones both loved (or the solo viewer loved),
 * sampled with a lean toward the strongest so each night draws from a different mix.
 */
function pickSeeds(rows: SeedRow[], watchWith: TonightContext["watchWith"], mediaType: MediaType) {
  const byTitle = new Map<number, { t: SeedRow["title"]; artem?: number; alexa?: number }>();
  for (const r of rows) {
    if (r.score === null) continue;
    const row = byTitle.get(r.title.tmdbId) ?? { t: r.title };
    if (r.person === "artem") row.artem = r.score;
    if (r.person === "alexa") row.alexa = r.score;
    byTitle.set(r.title.tmdbId, row);
  }
  const weighted = [...byTitle.values()]
    .filter((r) => mediaType === "any" || r.t.type === mediaType)
    .map((r) => {
      if (watchWith === "artem_solo") return { r, w: (r.artem ?? 0) === 2 ? 2 : (r.artem ?? 0) === 1 ? 0.5 : 0 };
      if (watchWith === "alexa_solo") return { r, w: (r.alexa ?? 0) === 2 ? 2 : (r.alexa ?? 0) === 1 ? 0.5 : 0 };
      if ((r.artem ?? 0) < 0 || (r.alexa ?? 0) < 0) return { r, w: 0 };
      const sum = (r.artem ?? 0) + (r.alexa ?? 0);
      return { r, w: sum >= 4 ? 3 : sum === 3 ? 2 : sum === 2 && r.artem !== undefined && r.alexa !== undefined ? 1 : 0 };
    })
    .filter((x) => x.w > 0);
  // Weighted sample without replacement (Efraimidis-Spirakis).
  return weighted
    .map((x) => ({ ...x, k: Math.random() ** (1 / x.w) }))
    .sort((a, b) => b.k - a.k)
    .slice(0, SEED_COUNT)
    .map((x) => ({ tmdbId: x.r.t.tmdbId, title: x.r.t.title, type: x.r.t.type as "movie" | "tv" }));
}

async function buildDiscoveries(
  seeds: { tmdbId: number; title: string; type: "movie" | "tv" }[],
  opts: { exclude: (tmdbId: number) => boolean; typeOk: (type: string) => boolean; minuteLimit: number | null },
): Promise<(PromptDiscoveryItem & { tmdbId: number })[]> {
  const [genres, lists] = await Promise.all([
    genreNames().catch(() => new Map<number, string>()),
    Promise.all(seeds.map((s) => getRecommendations(s.type, s.tmdbId).catch(() => [] as TmdbListItem[]))),
  ]);
  const agg = new Map<number, { item: TmdbListItem; type: "movie" | "tv"; because: string[] }>();
  seeds.forEach((seed, i) => {
    for (const item of lists[i]) {
      if (opts.exclude(item.id) || !opts.typeOk(seed.type)) continue;
      const row = agg.get(item.id) ?? { item, type: seed.type, because: [] };
      if (!row.because.includes(seed.title)) row.because.push(seed.title);
      agg.set(item.id, row);
    }
  });
  // Ranked by quality (vote-count-aware), with a small boost when several of their favorites point to it.
  let ranked = [...agg.values()]
    .map((r) => ({ ...r, score: qualityScore(r.item.vote_average, r.item.vote_count) + 0.1 * (r.because.length - 1) }))
    .sort((a, b) => b.score - a.score);

  // List results carry no runtime. With a time limit, check the top movies' runtimes
  // (cached detail lookups) so the prompt only offers ones that fit.
  if (opts.minuteLimit) {
    const limit = opts.minuteLimit;
    const head = ranked.slice(0, DISCOVERY_LIMIT + 5);
    const fits = await Promise.all(
      pooled(head, TMDB_CONCURRENCY, async (r) => {
        if (r.type !== "movie") return true;
        try {
          const runtime = (await getMovie(r.item.id)).runtime;
          return !runtime || runtime <= limit;
        } catch {
          return true;
        }
      }),
    );
    ranked = head.filter((_, i) => fits[i]);
  }

  return ranked
    .slice(0, DISCOVERY_LIMIT)
    .map((r, i) => {
      const date = r.item.release_date || r.item.first_air_date;
      return {
        handle: `D${i + 1}`,
        tmdbId: r.item.id,
        title: r.item.title ?? r.item.name ?? "Untitled",
        year: date ? parseInt(date.slice(0, 4)) : null,
        type: r.type,
        genres: (r.item.genre_ids ?? []).map((g) => genres.get(g)).filter((g): g is string => !!g),
        rating: r.item.vote_average,
        votes: r.item.vote_count,
        because: r.because,
      };
    });
}
