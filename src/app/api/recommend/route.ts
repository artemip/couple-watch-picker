import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { anthropic } from "@/lib/anthropic";
import {
  findTitle,
  getMovie,
  getTv,
  normalizeMovie,
  normalizeTv,
  pickTrailerKey,
  watchOptions,
  type TmdbMovie,
  type TmdbTv,
} from "@/lib/tmdb";
import type {
  Recommendation,
  RecommendationFailureReason,
  RecommendEvent,
  RecommendSlot,
  TitleData,
  TonightContext,
} from "@/lib/types";

export const maxDuration = 60;

const MODEL = "claude-sonnet-5-5";
const PICK_COUNT = 3;
/** How long to wait for watchlist streaming info before prompting Claude without it. */
const PROVIDER_BUDGET_MS = 1200;
const TMDB_CONCURRENCY = 16;

const SLOTS: RecommendSlot[] = ["safe", "artem", "alexa", "couple", "wildcard"];

interface RecommendationRequest extends TonightContext {
  failureReason?: RecommendationFailureReason;
  /** Titles rejected earlier in this picking session ("Not tonight", "Already watched"). */
  excludeTmdbIds?: number[];
  /** Titles shown in recent sessions on this device, to keep suggestions fresh. */
  recentTmdbIds?: number[];
  recentTitles?: string[];
}

interface ParsedPick {
  slot: RecommendSlot;
  source: "watchlist" | "discovery";
  titleId?: string;
  discoveryTitle?: string;
  discoveryYear?: number;
  discoveryType?: "movie" | "tv";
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

const FAILURE_REASON_LABELS: Record<RecommendationFailureReason, string> = {
  too_long: "The previous picks were too long. Favor shorter movies (under ~105 min) or single TV episodes.",
  wrong_mood: "The previous picks did not match tonight's mood. Try a clearly different tone.",
  already_seen: "They had already seen the previous picks. Favor less obvious titles.",
  unavailable: "The previous picks were not available to stream. Only pick titles with a known streaming service.",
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

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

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

export async function POST(req: NextRequest) {
  const ctx = (await req.json()) as RecommendationRequest;

  const [entries, ratings, history] = await Promise.all([
    prisma.watchlistEntry.findMany({
      where: { status: "active" },
      include: { title: true },
      orderBy: { addedAt: "desc" },
      take: 80,
    }),
    prisma.rating.findMany({
      include: { title: { select: { tmdbId: true, title: true, genres: true } } },
      orderBy: { updatedAt: "desc" },
      take: 250,
    }),
    prisma.watchHistory.findMany({
      select: { watchedAt: true, title: { select: { tmdbId: true, title: true } } },
      orderBy: { watchedAt: "desc" },
      take: 300,
    }),
  ]);

  // Everything they've already seen, plus anything rejected earlier this session.
  const sessionExcluded = new Set(
    (Array.isArray(ctx.excludeTmdbIds) ? ctx.excludeTmdbIds : [])
      .filter((id) => Number.isInteger(id) && id > 0)
      .slice(0, 100),
  );
  const watched = new Map<number, string>();
  for (const r of ratings) watched.set(r.title.tmdbId, r.title.title);
  for (const h of history) watched.set(h.title.tmdbId, h.title.title);
  // Shown on recent nights: kept out so each night brings something new. The
  // model ignores a soft "avoid these" too often, so this is enforced here.
  const recentIds = new Set(
    (Array.isArray(ctx.recentTmdbIds) ? ctx.recentTmdbIds : []).filter((id) => Number.isInteger(id)).slice(0, 60),
  );
  const hardExcluded = (tmdbId: number) => sessionExcluded.has(tmdbId) || watched.has(tmdbId);
  const typeOk = (type: string) => ctx.mediaType === "any" || !ctx.mediaType || type === ctx.mediaType;

  let candidates = entries.filter((e) => !hardExcluded(e.title.tmdbId) && typeOk(e.title.type));
  const fresh = candidates.filter((e) => !recentIds.has(e.title.tmdbId));
  // Small watchlist: let recent titles back in rather than leave too little to choose from.
  if (fresh.length >= 8) candidates = fresh;
  const isExcluded = (tmdbId: number) =>
    hardExcluded(tmdbId) || (recentIds.has(tmdbId) && !candidates.some((e) => e.title.tmdbId === tmdbId));
  // Short handles ("W1") instead of 25-char database ids, which the model miscopies.
  const shuffled = shuffle(candidates.map((e) => e.title));
  const byHandle = new Map(shuffled.map((t, i) => [`W${i + 1}`, t]));
  const byTmdbId = new Map(candidates.map((e) => [e.title.tmdbId, e.title]));

  // Start TMDB lookups for every candidate now. The prompt uses whatever has
  // come back within the budget; picks reuse the same in-flight promises.
  const settled = new Map<string, PickMetadata>();
  const metaPromises = new Map<string, Promise<PickMetadata>>();
  const jobs = pooled(candidates, TMDB_CONCURRENCY, async ({ title }) => {
    try {
      const meta = metadataFrom(await fetchRaw(title.type, title.tmdbId));
      settled.set(title.id, meta);
      return meta;
    } catch {
      return EMPTY_METADATA;
    }
  });
  candidates.forEach((e, i) => metaPromises.set(e.title.id, jobs[i]));
  await Promise.race([
    Promise.allSettled(jobs),
    new Promise((r) => setTimeout(r, PROVIDER_BUDGET_MS)),
  ]);

  const recentTitles = (Array.isArray(ctx.recentTitles) ? ctx.recentTitles : [])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.slice(0, 100))
    .slice(0, 60);
  const prompt = buildPrompt(ctx, byHandle, settled, ratings, [...watched.values()], recentTitles);

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: RecommendEvent) => controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));

      const usedTmdbIds = new Set<number>();
      let emitted = 0;
      const inFlight: Promise<void>[] = [];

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

        if (p.source === "watchlist" && p.titleId) {
          const title = byHandle.get(p.titleId.trim().toUpperCase());
          if (!title || usedTmdbIds.has(title.tmdbId)) return null;
          usedTmdbIds.add(title.tmdbId);
          const meta = (await metaPromises.get(title.id)) ?? EMPTY_METADATA;
          return { ...base, titleId: title.id, title: toTitleData(title), ...meta };
        }

        if (p.source === "discovery" && p.discoveryTitle) {
          const found = await findTitle(p.discoveryTitle, p.discoveryType ?? (ctx.mediaType === "tv" ? "tv" : "movie"), p.discoveryYear);
          if (!found || isExcluded(found.id) || usedTmdbIds.has(found.id)) return null;
          if (ctx.mediaType && ctx.mediaType !== "any" && found.type !== ctx.mediaType) return null;
          usedTmdbIds.add(found.id);

          // Claude sometimes "discovers" something already on the watchlist.
          const saved = byTmdbId.get(found.id);
          if (saved) {
            const meta = (await metaPromises.get(saved.id)) ?? EMPTY_METADATA;
            return { ...base, titleId: saved.id, title: toTitleData(saved), ...meta };
          }

          const raw = await fetchRaw(found.type, found.id);
          const full = found.type === "movie" ? normalizeMovie(raw as TmdbMovie) : normalizeTv(raw as TmdbTv);
          const title: TitleData = { id: `discovery-${found.id}`, ...full };
          return { ...base, titleId: title.id, title, ...metadataFrom(raw) };
        }
        return null;
      }

      // Sonnet 5.5 thinks by default, which cost ~7s before the first word.
      // This is a ranking task, not a reasoning one: no thinking, medium effort.
      const stream = anthropic.messages.stream({
        model: MODEL,
        max_tokens: 1500,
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
              if (!pick || emitted >= PICK_COUNT) return;
              emitted++;
              send({ type: "pick", pick });
              // Got enough: stop paying for (and waiting on) the backup line.
              if (emitted >= PICK_COUNT) stream.abort();
            })
            .catch((err) => console.error("pick resolve failed", err)),
        );
      }

      try {
        let buffer = "";
        stream.on("text", (delta) => {
          buffer += delta;
          let nl: number;
          while ((nl = buffer.indexOf("\n")) >= 0) {
            handleLine(buffer.slice(0, nl));
            buffer = buffer.slice(nl + 1);
          }
        });
        try {
          await stream.finalMessage();
        } catch (err) {
          // abort() after enough picks lands here; anything else is a real failure.
          if (emitted < PICK_COUNT && !stream.aborted) throw err;
        }
        handleLine(buffer);
        await Promise.allSettled(inFlight);
        send({ type: "done", count: emitted });
      } catch (err) {
        console.error(err);
        const message = err instanceof Error ? err.message : "Unknown error";
        if (emitted === 0) send({ type: "error", error: `Recommendation failed: ${message}` });
        else send({ type: "done", count: emitted });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}

interface RatingRow {
  person: string;
  score: number | null;
  wouldRewatch: boolean | null;
  tags: string[];
  note: string | null;
  title: { title: string; genres: string[] };
}

function tasteBlurb(list: RatingRow[]) {
  if (list.length === 0) return "No ratings yet.";
  const fmt = (r: RatingRow) => {
    const extras = [...r.tags.slice(0, 2), r.note?.slice(0, 60)].filter(Boolean).join("; ");
    return extras ? `${r.title.title} (${extras})` : r.title.title;
  };
  const loved = list.filter((r) => r.score === 2);
  const liked = list.filter((r) => r.score === 1);
  const disliked = list.filter((r) => (r.score ?? 0) < 0);
  const genreCounts: Record<string, number> = {};
  for (const r of list) for (const g of r.title.genres) genreCounts[g] = (genreCounts[g] ?? 0) + (r.score ?? 0);
  const ranked = Object.entries(genreCounts).sort((a, b) => b[1] - a[1]);
  const lines: string[] = [];
  if (loved.length) lines.push(`Loved: ${loved.slice(0, 15).map(fmt).join(", ")}`);
  if (liked.length) lines.push(`Liked: ${liked.slice(0, 12).map(fmt).join(", ")}`);
  if (disliked.length) lines.push(`Disliked: ${disliked.slice(0, 10).map(fmt).join(", ")}`);
  const top = ranked.filter(([, n]) => n > 0).slice(0, 5).map(([g]) => g);
  const bottom = ranked.filter(([, n]) => n < 0).slice(-3).map(([g]) => g);
  if (top.length) lines.push(`Favorite genres: ${top.join(", ")}`);
  if (bottom.length) lines.push(`Least favorite genres: ${bottom.join(", ")}`);
  return lines.join("\n");
}

function buildPrompt(
  ctx: RecommendationRequest,
  watchlist: Map<string, TitleData>,
  providerInfo: Map<string, PickMetadata>,
  ratings: RatingRow[],
  watchedTitles: string[],
  recentTitles: string[],
) {
  const watchlistBlurb = watchlist.size
    ? [...watchlist]
        .map(([handle, t]) => {
          const meta = providerInfo.get(t.id);
          const where = !meta
            ? "availability unknown"
            : meta.providerKind
              ? `${meta.providerKind === "stream" ? "streaming" : meta.providerKind}: ${meta.providers.slice(0, 3).join(", ")}`
              : "not available in US";
          return `- ${handle}: ${t.title} (${t.year ?? "?"}) | ${t.type} | ${t.genres.slice(0, 3).join(", ")} | ${t.runtime ?? "?"} min | ${where}`;
        })
        .join("\n")
    : "(empty)";

  const watchWithLabel =
    ctx.watchWith === "artem_solo" ? "Artem watching solo" : ctx.watchWith === "alexa_solo" ? "Alexa watching solo" : "Watching together";

  const contextBlurb = [
    `Watching: ${watchWithLabel}`,
    ctx.mediaType && ctx.mediaType !== "any" ? `Type: ${ctx.mediaType === "movie" ? "Movies only" : "TV shows only"}` : null,
    ctx.energy ? `Energy level: ${ctx.energy}` : null,
    ctx.moods?.length ? `Genre mood: ${ctx.moods.join(", ")}` : null,
    ctx.vibe?.length ? `Vibe: ${ctx.vibe.join(", ")}` : null,
    ctx.veto ? `Hard veto: ${ctx.veto}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const feedback = ctx.failureReason ? FAILURE_REASON_LABELS[ctx.failureReason] : null;

  return `You recommend movies and TV for Artem and Alexa, a couple deciding what to watch tonight.

TONIGHT:
${contextBlurb}

ARTEM'S TASTE:
${tasteBlurb(ratings.filter((r) => r.person === "artem"))}

ALEXA'S TASTE:
${tasteBlurb(ratings.filter((r) => r.person === "alexa"))}

WATCHLIST (saved titles, random order; ones already seen or rejected tonight are removed):
${watchlistBlurb}

ALREADY SEEN (never suggest):
${watchedTitles.slice(0, 150).join(", ") || "None yet."}
${recentTitles.length ? `\nRECENTLY SUGGESTED (shown on earlier nights; they will be filtered out, so pick something else): ${recentTitles.join(", ")}\n` : ""}${feedback ? `\nFEEDBACK ON THE LAST SET: ${feedback}\n` : ""}
TASK: Output 4 picks, best first. Only the first 3 that check out will be shown; the 4th is a backup.

Slots: line 1 is "safe", line 2 is "couple", line 3 is "wildcard", line 4 is a backup with whichever slot it fits.
- safe: most likely to please both, clear fit for tonight
- couple: best for watching together (if solo: best for that person)
- wildcard: a stretch that could be a great surprise

Rules:
- Mix sources: 1-2 from the WATCHLIST (source "watchlist", titleId is its handle like "W7") and the rest new discoveries (source "discovery"). If the watchlist is empty, all discoveries.
- Discoveries should feel tailored to these two people, not a generic "best of" list. Skip the obvious canon picks unless they fit tonight unusually well.
- Prefer titles they can stream tonight. Avoid ones marked "not available in US".
- Discoveries must be real, reasonably well-known titles with their exact original title and release year. Not on the watchlist, not already seen.
- Respect the media type, vibe, mood, energy, and veto. Don't default to the most famous title on the list; tonight's context matters more.
- Be specific in whyTonight: tie it to their ratings or tonight's vibe. If taste data is thin, say so.
- Decide each pick before you write its line. Every line is final and shown to them as-is.

FORMAT: exactly 4 lines, one compact JSON object per line, nothing else (no prose, no code fences, no array):
{"slot":"safe","source":"watchlist","titleId":"W7","whyTonight":"<1-2 sentences>","whyMiss":"<1 sentence>","artemFit":"great|good|meh|risky","alexaFit":"great|good|meh|risky","watchTogether":true}
{"slot":"wildcard","source":"discovery","discoveryTitle":"<title>","discoveryYear":2019,"discoveryType":"movie|tv","whyTonight":"...","whyMiss":"...","artemFit":"good","alexaFit":"great","watchTogether":true}`;
}
