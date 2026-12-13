import type { PersonPrefs, RecommendationFailureReason, TonightContext } from "@/lib/types";
import { TIME_LIMIT_MIN } from "@/lib/types";

/** A rating row as the recommender reads it. */
export interface RatedTitle {
  person: string;
  score: number | null;
  wouldRewatch: boolean | null;
  tags: string[];
  note: string | null;
  title: { tmdbId: number; title: string; year: number | null; genres: string[] };
}

export interface PromptWatchlistItem {
  handle: string;
  title: string;
  year: number | null;
  type: string;
  genres: string[];
  runtime: number | null;
  rating: number | null;
  votes: number;
}

export interface PromptDiscoveryItem {
  handle: string;
  title: string;
  year: number | null;
  type: "movie" | "tv";
  genres: string[];
  rating: number;
  votes: number;
  /** Titles they loved that TMDB says this is like. */
  because: string[];
}

/** TMDB average shrunk toward a typical score when there are few votes, so 9.1 from 40 votes doesn't beat 8.3 from 20k. */
export function qualityScore(rating: number | null, votes: number, prior = 6.8, weight = 400): number {
  if (rating === null || votes <= 0) return prior - 0.5;
  return (votes / (votes + weight)) * rating + (weight / (votes + weight)) * prior;
}

const SCORE_LABEL: Record<number, string> = { 2: "loved", 1: "liked", [-1]: "meh", [-2]: "hated" };

function label(t: { title: string; year: number | null }) {
  return t.year ? `${t.title} (${t.year})` : t.title;
}

/**
 * Both people's taste, organized around what matters for picking together:
 * shared loves, splits, and dislikes (the strongest signal for a selective couple).
 */
export function tasteProfile(ratings: RatedTitle[]): string {
  if (ratings.length === 0) return "No ratings yet. Say so, and lean on tonight's answers.";

  const byTitle = new Map<number, { t: RatedTitle["title"]; artem?: number; alexa?: number; notes: string[] }>();
  for (const r of ratings) {
    if (r.score === null) continue;
    const row = byTitle.get(r.title.tmdbId) ?? { t: r.title, notes: [] };
    if (r.person === "artem") row.artem = r.score;
    if (r.person === "alexa") row.alexa = r.score;
    const extra = [...r.tags, r.note].filter(Boolean).join("; ");
    if (extra && !row.notes.includes(extra)) row.notes.push(extra);
    byTitle.set(r.title.tmdbId, row);
  }

  const fmt = (row: { t: RatedTitle["title"]; notes: string[] }, scores?: string) =>
    `${label(row.t)}${scores ? ` [${scores}]` : ""}${row.notes.length ? ` "${row.notes.join("; ").slice(0, 90)}"` : ""}`;
  const both = [...byTitle.values()].filter((r) => r.artem !== undefined && r.alexa !== undefined);
  const onlyArtem = [...byTitle.values()].filter((r) => r.artem !== undefined && r.alexa === undefined);
  const onlyAlexa = [...byTitle.values()].filter((r) => r.alexa !== undefined && r.artem === undefined);

  const bothLoved = both.filter((r) => r.artem! > 0 && r.alexa! > 0).sort((a, b) => b.artem! + b.alexa! - (a.artem! + a.alexa!));
  const split = both.filter((r) => (r.artem! > 0) !== (r.alexa! > 0));
  const bothDisliked = both.filter((r) => r.artem! < 0 && r.alexa! < 0);
  const scoresOf = (r: { artem?: number; alexa?: number }) =>
    [r.artem !== undefined ? `Artem ${SCORE_LABEL[r.artem]}` : null, r.alexa !== undefined ? `Alexa ${SCORE_LABEL[r.alexa]}` : null]
      .filter(Boolean)
      .join(", ");

  const lines: string[] = [];
  const section = (title: string, rows: string[], cap: number) => {
    if (rows.length) lines.push(`${title}: ${rows.slice(0, cap).join("; ")}`);
  };
  section("WATCHED TOGETHER, BOTH LIKED (strongest first)", bothLoved.map((r) => fmt(r, r.artem! + r.alexa! === 4 ? "both loved" : scoresOf(r))), 40);
  section("WATCHED TOGETHER, THEY SPLIT", split.map((r) => fmt(r, scoresOf(r))), 30);
  section("WATCHED TOGETHER, BOTH DISLIKED", bothDisliked.map((r) => fmt(r, scoresOf(r))), 30);
  section("ARTEM ON HIS OWN", onlyArtem.sort((a, b) => b.artem! - a.artem!).map((r) => fmt(r, SCORE_LABEL[r.artem!])), 25);
  section("ALEXA ON HER OWN", onlyAlexa.sort((a, b) => b.alexa! - a.alexa!).map((r) => fmt(r, SCORE_LABEL[r.alexa!])), 25);

  for (const person of ["artem", "alexa"] as const) {
    const net: Record<string, number> = {};
    for (const r of ratings) if (r.person === person && r.score !== null) for (const g of r.title.genres) net[g] = (net[g] ?? 0) + r.score;
    const ranked = Object.entries(net).sort((a, b) => b[1] - a[1]);
    const up = ranked.filter(([, n]) => n > 0).slice(0, 4).map(([g]) => g);
    const down = ranked.filter(([, n]) => n < 0).slice(-3).map(([g]) => g);
    const name = person === "artem" ? "Artem" : "Alexa";
    if (up.length || down.length) lines.push(`${name}'s genre lean: likes ${up.join(", ") || "n/a"}; cooler on ${down.join(", ") || "n/a"}`);
  }
  return lines.join("\n");
}

function prefsLine(p: PersonPrefs | undefined) {
  if (!p) return "hasn't answered";
  const parts = [
    p.energy ? `energy ${p.energy}` : null,
    p.moods.length ? `genres: ${p.moods.join(", ")}` : null,
    p.vibe.length ? `vibe: ${p.vibe.join(", ")}` : null,
    p.veto ? `veto: ${p.veto}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join("; ") : "open to anything";
}

export function contextBlurb(ctx: TonightContext): string {
  const watchWith =
    ctx.watchWith === "artem_solo" ? "Artem watching solo" : ctx.watchWith === "alexa_solo" ? "Alexa watching solo" : "Watching together";
  const time = ctx.time ?? "any";
  const limit = TIME_LIMIT_MIN[time];
  return [
    `Watching: ${watchWith}`,
    ctx.mediaType && ctx.mediaType !== "any" ? `Type: ${ctx.mediaType === "movie" ? "movies only" : "TV shows only"}` : null,
    time === "episode" ? "Time: one TV episode" : limit ? `Time: under ${limit} minutes` : null,
    ctx.people ? `Artem tonight: ${prefsLine(ctx.people.artem)}` : null,
    ctx.people ? `Alexa tonight: ${prefsLine(ctx.people.alexa)}` : null,
    ctx.energy ? `Energy: ${ctx.energy}` : null,
    ctx.moods?.length ? `Genres: ${ctx.moods.join(", ")}` : null,
    ctx.vibe?.length ? `Vibe: ${ctx.vibe.join(", ")}` : null,
    ctx.veto ? `Hard veto: ${ctx.veto}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

const FAILURE_REASON_LABELS: Record<RecommendationFailureReason, string> = {
  too_long: "The previous picks were too long. Go clearly shorter.",
  wrong_mood: "The previous picks did not match tonight's mood. Try a clearly different tone.",
  already_seen: "They had already seen the previous picks. Favor less obvious titles.",
  unavailable: "The previous picks were hard to find. Favor titles that are easy to stream or rent.",
};

export interface PromptInput {
  ctx: TonightContext;
  failureReason?: RecommendationFailureReason;
  taste: string;
  watchlist: PromptWatchlistItem[];
  discoveries: PromptDiscoveryItem[];
  watchedTitles: string[];
  recentTitles: string[];
  lineCount: number;
}

const rating = (r: number | null, v: number) => (r === null || v === 0 ? "no rating" : `TMDB ${r.toFixed(1)} (${v >= 1000 ? `${Math.round(v / 1000)}k` : v} votes)`);

export function buildPrompt(input: PromptInput): string {
  const { ctx } = input;
  const watchlist = input.watchlist.length
    ? input.watchlist
        .map((w) => `- ${w.handle}: ${label(w)} | ${w.type} | ${w.genres.slice(0, 3).join(", ")} | ${w.runtime ?? "?"} min | ${rating(w.rating, w.votes)}`)
        .join("\n")
    : "(empty)";
  const discoveries = input.discoveries.length
    ? input.discoveries
        .map((d) => `- ${d.handle}: ${label(d)} | ${d.type} | ${d.genres.slice(0, 3).join(", ")} | ${rating(d.rating, d.votes)} | like: ${d.because.slice(0, 2).join(", ")}`)
        .join("\n")
    : "(none)";
  const feedback = input.failureReason ? FAILURE_REASON_LABELS[input.failureReason] : null;
  const solo = ctx.watchWith !== "together";

  return `You pick what Artem and Alexa, a couple, watch tonight. They are selective: they would rather rent a great film than settle for an average one that happens to be on a service they have. Quality and fit matter; streaming availability does not.

TONIGHT:
${contextBlurb(ctx)}

THEIR RATINGS:
${input.taste}

THEIR WATCHLIST (saved by them; best rated first):
${watchlist}

CANDIDATES FROM TMDB (similar to titles they loved; best rated first):
${discoveries}

ALREADY SEEN (never suggest): ${input.watchedTitles.slice(0, 200).join(", ") || "none"}
${input.recentTitles.length ? `\nSHOWN ON RECENT NIGHTS (will be filtered out; pick others): ${input.recentTitles.join(", ")}\n` : ""}${feedback ? `\nFEEDBACK ON THE LAST SET: ${feedback}\n` : ""}
HOW TO CHOOSE:
- Judge each title by (1) how likely ${solo ? "this person is" : "both of them are"} to love it, given their ratings, (2) how good it is (critical reputation and TMDB score), and (3) fit with tonight's answers. A split or a dislike from either of them is a strong warning when watching together.
- Use what you know about each title, not just its genre: tone, pacing, how dark or gory, how demanding.
- Mix sources: at least one from the WATCHLIST and at least one from the CANDIDATES. If a strong title fits better than anything listed, you may name it as source "other" (real title, exact original title and year).
- Respect the type, time limit, and every veto strictly.${ctx.people ? " In two-phone mode, find the overlap of what each wants; never violate either person's veto." : ""}
- Skip obvious canon picks unless they fit tonight unusually well.
- Line 1 slot "safe" (most likely to please ${solo ? "them" : "both"}), line 2 "couple" (${solo ? "best for this person tonight" : "best for watching together"}), line 3 "wildcard" (a confident stretch). Remaining lines are backups in case a title gets filtered out; give each whichever slot fits.
- whyTonight: 1-2 specific sentences tying it to titles they rated or tonight's answers. whyMiss: one honest sentence.

FORMAT: exactly ${input.lineCount} lines, one compact JSON object per line, nothing else (no prose, no code fences):
{"slot":"safe","source":"watchlist","handle":"W3","whyTonight":"...","whyMiss":"...","artemFit":"great|good|meh|risky","alexaFit":"great|good|meh|risky","watchTogether":true}
{"slot":"couple","source":"candidate","handle":"D7","whyTonight":"...","whyMiss":"...","artemFit":"good","alexaFit":"great","watchTogether":true}
{"slot":"wildcard","source":"other","title":"<exact title>","year":2016,"type":"movie|tv","whyTonight":"...","whyMiss":"...","artemFit":"good","alexaFit":"good","watchTogether":true}`;
}
