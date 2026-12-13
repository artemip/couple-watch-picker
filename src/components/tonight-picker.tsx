"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { TitleDetailDialog } from "@/components/title-detail";
import { PROVIDER_KIND_LABEL } from "@/lib/types";
import type { WatchSessionData, TonightContext, Recommendation, RecommendationFailureReason, RecommendEvent, RecommendSlot, EnergyLevel, MediaType, TimeBudget, WatchWith } from "@/lib/types";
import { POSTER_BASE } from "@/lib/tmdb";
import { useTrailer } from "@/lib/use-trailer";
import { useUser } from "@/components/providers";

export const MOODS = ["Comedy", "Drama", "Thriller", "Horror", "Action", "Sci-Fi", "Romance", "Documentary", "Animation"];
export const VIBES = [
  "Date night", "Comfort rewatch", "Deep focus", "Something new",
  "Feel-good", "Mind-bending", "Emotional gut-punch", "Edge of seat",
  "Slow burn", "Visual feast", "Dark & twisted",
];

export const ENERGY_OPTIONS: { value: EnergyLevel; label: string }[] = [
  { value: "low", label: "Easy" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "Intense" },
];

export const TYPE_OPTIONS: { value: MediaType; label: string }[] = [
  { value: "any", label: "Any" },
  { value: "movie", label: "Movie" },
  { value: "tv", label: "TV Show" },
];

export const TIME_OPTIONS: { value: TimeBudget; label: string }[] = [
  { value: "any", label: "Any length" },
  { value: "short", label: "≤ 100 min" },
  { value: "standard", label: "≤ 2h 20" },
  { value: "episode", label: "1 episode" },
];

const WATCH_WITH_OPTIONS: { value: WatchWith; label: string }[] = [
  { value: "together", label: "Together" },
  { value: "artem_solo", label: "Artem solo" },
  { value: "alexa_solo", label: "Alexa solo" },
];

const FIT_COLORS: Record<string, string> = {
  great: "text-emerald-400",
  good: "text-zinc-300",
  meh: "text-zinc-500",
  risky: "text-red-400",
};
const FIT_ICONS: Record<string, string> = { great: "▲▲", good: "▲", meh: "—", risky: "▼" };

const SLOT_META: Record<RecommendSlot, { label: string; colorKey: "artem" | "alexa" | "accent" | string }> = {
  safe:     { label: "Safe pick",     colorKey: "#38bdf8" },
  artem:    { label: "Artem's pick",  colorKey: "artem" },
  alexa:    { label: "Alexa's pick",  colorKey: "alexa" },
  couple:   { label: "Together pick", colorKey: "accent" },
  wildcard: { label: "Wildcard",      colorKey: "#c084fc" },
};

type Score = -2 | -1 | 1 | 2;
const SCORE_OPTIONS: { value: Score; emoji: string; label: string }[] = [
  { value: -2, emoji: "👎👎", label: "Hated" },
  { value: -1, emoji: "👎", label: "Meh" },
  { value: 1, emoji: "👍", label: "Liked" },
  { value: 2, emoji: "👍👍", label: "Loved" },
];

const FAILURE_OPTIONS: { value: RecommendationFailureReason; label: string }[] = [
  { value: "too_long", label: "Too long" },
  { value: "wrong_mood", label: "Wrong mood" },
  { value: "already_seen", label: "Already seen" },
  { value: "unavailable", label: "Not available" },
];

function hexAlpha(hex: string, opacity: number) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${opacity})`;
}

// Titles suggested on this device recently, so each night brings fresh options.
const RECENT_KEY = "cwp:recent-picks";
const RECENT_MAX = 40;
const RECENT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

interface RecentPick { id: number; title: string; at: number }

function readRecent(): RecentPick[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as RecentPick[];
    const cutoff = Date.now() - RECENT_TTL_MS;
    return raw.filter((r) => Number.isInteger(r.id) && r.at > cutoff);
  } catch {
    return [];
  }
}

function rememberPick(tmdbId: number, title: string) {
  try {
    const next = [{ id: tmdbId, title, at: Date.now() }, ...readRecent().filter((r) => r.id !== tmdbId)].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable (private mode): suggestions just won't rotate.
  }
}

function recentPayload() {
  const recent = readRecent();
  return { recentTmdbIds: recent.map((r) => r.id), recentTitles: recent.map((r) => r.title ?? "").filter(Boolean) };
}

const defaultContext: TonightContext = { energy: null, moods: [], mediaType: "any", vibe: [], watchWith: "together", veto: "", time: "any" };

interface SessionMode {
  code: string;
  ctx: TonightContext;
  onChangeAnswers: () => void;
}

export function TonightPicker({ session }: { session?: SessionMode } = {}) {
  const { colors, accent } = useUser();
  const router = useRouter();
  const [ctx, setCtx] = useState<TonightContext>(session?.ctx ?? defaultContext);
  const [picks, setPicks] = useState<Recommendation[] | null>(null);
  const [starting, setStarting] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [showMood, setShowMood] = useState(false);
  const [showTwoPhone, setShowTwoPhone] = useState(false);
  const moodCount = (ctx.energy ? 1 : 0) + ctx.moods.length + ctx.vibe.length + (ctx.veto.trim() ? 1 : 0);
  // Titles turned down this session. Never sent again until "Start over"; nothing is saved to the watchlist.
  const [sessionExcluded, setSessionExcluded] = useState<number[]>([]);
  const [keptIds, setKeptIds] = useState<string[]>([]);
  const [selectedPick, setSelectedPick] = useState<Recommendation | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ratingModal, setRatingModal] = useState<Recommendation | null>(null);
  const [detailPick, setDetailPick] = useState<Recommendation | null>(null);

  function toggleMood(m: string) {
    setCtx((c) => ({ ...c, moods: c.moods.includes(m) ? c.moods.filter((x) => x !== m) : [...c.moods, m] }));
  }
  function toggleVibe(v: string) {
    setCtx((c) => ({ ...c, vibe: c.vibe.includes(v) ? c.vibe.filter((x) => x !== v) : [...c.vibe, v] }));
  }

  /** Read NDJSON pick events from /api/recommend. Returns how many picks arrived. */
  async function readPicks(res: Response) {
    let received = 0;
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += value;
      const lines = buffer.split("\n");
      buffer = done ? "" : lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line) as RecommendEvent;
        if (event.type === "pick") {
          received++;
          rememberPick(event.pick.title.tmdbId, event.pick.title.title);
          setPicks((current) => [...(current ?? []), event.pick]);
        } else if (event.type === "error") {
          throw new Error(event.error);
        }
      }
      if (done) break;
    }
    return received;
  }

  async function findPicks(failureReason?: RecommendationFailureReason) {
    const excludeTmdbIds = failureReason ? sessionExcluded : [];
    if (!failureReason) {
      setSessionExcluded([]);
      setKeptIds([]);
      setSelectedPick(null);
    }
    setLoading(true);
    setError(null);
    setPicks(null);
    let received = 0;
    try {
      const res = await fetch("/api/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...ctx, failureReason, excludeTmdbIds, ...recentPayload() }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Something went wrong");
      }
      if (failureReason) setKeptIds([]);
      received = await readPicks(res);
      if (received === 0) throw new Error("No picks came back. Try again or loosen tonight's filters.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      if (received === 0) setPicks(failureReason ? [] : null);
    } finally {
      setLoading(false);
    }
  }

  // Two-phone mode: the first phone to ask generates (and saves) the picks; the other follows along.
  const sessionCode = session?.code;
  useEffect(() => {
    if (!sessionCode) return;
    let cancelled = false;
    const abort = new AbortController();
    const code = sessionCode;
    async function start() {
      setLoading(true);
      setError(null);
      setPicks(null);
      try {
        const res = await fetch("/api/recommend", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionCode: code, ...recentPayload() }),
          signal: abort.signal,
        });
        if (res.ok && res.body) {
          const received = await readPicks(res);
          if (received === 0) throw new Error("No picks came back. Try again.");
          return;
        }
        if (res.status !== 409) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? "Something went wrong");
        }
        // The other phone is generating: show its picks as they're saved.
        for (;;) {
          if (cancelled) return;
          const r = await fetch(`/api/sessions/${code}`, { cache: "no-store", signal: abort.signal });
          if (!r.ok) throw new Error("This session has expired.");
          const { session: s } = (await r.json()) as { session: WatchSessionData };
          setPicks(s.picks.length ? s.picks : null);
          if (s.status === "ready") {
            s.picks.forEach((p) => rememberPick(p.title.tmdbId, p.title.title));
            return;
          }
          if (s.status === "error") throw new Error("Couldn't find picks. Try again.");
          await new Promise((r) => setTimeout(r, 1200));
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Something went wrong");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void start();
    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [sessionCode]);

  async function startTwoPhone() {
    setStarting(true);
    setError(null);
    try {
      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mediaType: ctx.mediaType, time: ctx.time ?? "any" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not start");
      router.push(`/together/${data.session.code}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start");
      setStarting(false);
    }
  }

  function rejectPick(pick: Recommendation) {
    setSessionExcluded((current) => current.includes(pick.title.tmdbId) ? current : [...current, pick.title.tmdbId]);
    setKeptIds((current) => current.filter((id) => id !== pick.titleId));
    setPicks((current) => current?.filter((item) => item.titleId !== pick.titleId) ?? current);
  }

  function toggleKeep(pick: Recommendation) {
    setKeptIds((current) => current.includes(pick.titleId)
      ? current.filter((id) => id !== pick.titleId)
      : [...current, pick.titleId]);
  }

  function resetFlow() {
    if (session) {
      session.onChangeAnswers();
      return;
    }
    setPicks(null);
    setSessionExcluded([]);
    setKeptIds([]);
    setSelectedPick(null);
    setError(null);
  }

  const finalPick = selectedPick ?? (!loading && picks?.length === 1 ? picks[0] : null);

  return (
    <div className="mx-auto max-w-lg px-4 py-6 space-y-6">
      <div>
        <h1 className="text-balance text-2xl font-semibold">{session ? "Tonight, together" : "Tonight"}</h1>
        <p className="text-sm text-zinc-400 mt-0.5">{session ? `Session ${session.code} · picks for both of you` : "What are we watching?"}</p>
      </div>

      {!session && picks === null && !loading && !finalPick && <div className="rounded-[24px] border border-white/8 bg-zinc-900 p-4 space-y-3">
        <Segmented label="Who" options={WATCH_WITH_OPTIONS} value={ctx.watchWith} onChange={(v) => setCtx((c) => ({ ...c, watchWith: v }))} />
        <Segmented label="Type" options={TYPE_OPTIONS} value={ctx.mediaType} onChange={(v) => setCtx((c) => ({ ...c, mediaType: v, time: v === "movie" && c.time === "episode" ? "any" : c.time }))} />
        <Segmented label="Time" options={TIME_OPTIONS} value={ctx.time ?? "any"} onChange={(v) => setCtx((c) => ({ ...c, time: v, mediaType: v === "episode" ? "tv" : c.mediaType }))} />

        <div className="border-t border-white/6 pt-3">
          <button
            type="button"
            onClick={() => setShowMood((v) => !v)}
            aria-expanded={showMood}
            className="flex w-full items-center justify-between text-left text-sm text-zinc-300 hover:text-zinc-100 cursor-pointer"
          >
            <span>
              Mood and vetoes
              <span className="ml-2 text-zinc-500">{moodCount ? `${moodCount} set` : "optional"}</span>
            </span>
            <span aria-hidden className={`text-zinc-500 transition-transform ${showMood ? "rotate-180" : ""}`}>⌄</span>
          </button>
          {showMood && (
            <div className="mt-4 space-y-4">
              <ChipGroup label="Energy">
                {ENERGY_OPTIONS.map(({ value, label }) => (
                  <Chip key={value} active={ctx.energy === value} accent={accent} onClick={() => setCtx((c) => ({ ...c, energy: c.energy === value ? null : value }))}>{label}</Chip>
                ))}
              </ChipGroup>
              <ChipGroup label="Mood">
                {MOODS.map((m) => <Chip key={m} active={ctx.moods.includes(m)} accent={accent} onClick={() => toggleMood(m)}>{m}</Chip>)}
              </ChipGroup>
              <ChipGroup label="Vibe">
                {VIBES.map((v) => <Chip key={v} active={ctx.vibe.includes(v)} accent={accent} onClick={() => toggleVibe(v)}>{v}</Chip>)}
              </ChipGroup>
              <input
                type="text"
                placeholder="Hard veto tonight (eg. nothing bleak)"
                aria-label="Hard veto tonight"
                value={ctx.veto}
                onChange={(e) => setCtx((c) => ({ ...c, veto: e.target.value }))}
                className="w-full rounded-full border border-white/8 bg-white/5 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-600 outline-none focus:a-border-50 transition-colors"
              />
            </div>
          )}
        </div>
      </div>}

      {!session && picks === null && !loading && !finalPick && (
        <div className="space-y-3">
          <button
            onClick={() => findPicks()}
            className="w-full rounded-full a-bg py-3.5 text-[15px] font-semibold text-black hover:opacity-90 cursor-pointer"
          >
            Find three picks
          </button>
          {ctx.watchWith === "together" && !showTwoPhone && (
            <button type="button" onClick={() => setShowTwoPhone(true)} className="w-full py-2 text-sm text-zinc-500 hover:text-zinc-300 cursor-pointer">
              Answering on two phones?
            </button>
          )}
          {ctx.watchWith === "together" && showTwoPhone && (
            <div className="rounded-[24px] border border-white/8 bg-zinc-900 p-4 space-y-3">
              <div>
                <p className="text-sm font-medium text-zinc-200">Answer on two phones</p>
                <p className="mt-0.5 text-pretty text-xs text-zinc-500">Each of you picks your own mood and vetoes; the picks fit both. Type and time above are shared.</p>
              </div>
              <button
                type="button"
                onClick={startTwoPhone}
                disabled={starting}
                className="w-full rounded-full border border-white/10 bg-white/5 py-3 text-sm font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50 cursor-pointer"
              >
                {starting ? "Starting..." : "Start a two-phone session"}
              </button>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const code = joinCode.trim().toUpperCase();
                  if (code.length === 4) router.push(`/together/${code}`);
                }}
              >
                <input
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4))}
                  placeholder="Join with code"
                  aria-label="Session code"
                  autoCapitalize="characters"
                  className="min-w-0 flex-1 rounded-full border border-white/8 bg-white/5 px-4 py-2.5 text-sm tracking-widest text-zinc-100 placeholder:tracking-normal placeholder:text-zinc-600 outline-none focus:a-border-50"
                />
                <button type="submit" disabled={joinCode.length !== 4} className="rounded-full border border-white/10 px-4 text-sm text-zinc-200 hover:bg-white/5 disabled:opacity-40 cursor-pointer">
                  Join
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      {session && !loading && !finalPick && (!picks || picks.length === 0) && error && (
        <button type="button" onClick={session.onChangeAnswers} className="w-full rounded-full border border-white/10 py-3 text-sm text-zinc-200 hover:bg-white/5 cursor-pointer">
          Back to our answers
        </button>
      )}

      {error && <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-400">{error}</div>}

      {!finalPick && picks && picks.length > 0 && (
        <div className="space-y-4">
          <div>
            <p className="text-sm font-medium text-zinc-200">
              {loading ? "Finding picks..." : picks.length === 2 ? "Compare the final two" : picks.length === 1 ? "One pick left" : "Picks for tonight"}
            </p>
            <p className="mt-1 text-pretty text-sm text-zinc-500">
              {picks.length === 2
                ? "Choose one, or remove the title that fits less."
                : "Tap a card for the full reasoning. Keep the good ones, drop the rest."}
            </p>
          </div>
          {picks.map((pick) => (
            <RecommendCard
              key={pick.titleId}
              pick={pick}
              colors={colors}
              accent={accent}
              comparing={picks.length === 2}
              kept={keptIds.includes(pick.titleId)}
              onKeep={() => toggleKeep(pick)}
              onReject={() => rejectPick(pick)}
              onChoose={() => setSelectedPick(pick)}
              onAlreadyWatched={() => setRatingModal(pick)}
              onOpenDetails={() => setDetailPick(pick)}
            />
          ))}
          <button type="button" onClick={resetFlow} className="w-full py-2 text-sm text-zinc-500 hover:text-zinc-300 cursor-pointer">
            Change tonight&apos;s preferences
          </button>
        </div>
      )}

      {!loading && picks && picks.length === 0 && !finalPick && (
        <div className="rounded-[24px] border border-white/8 bg-zinc-900 p-6 space-y-4">
          <div>
            <h2 className="text-balance text-lg font-semibold text-zinc-100">What missed?</h2>
            <p className="mt-1 text-pretty text-sm text-zinc-400">Choose the main reason. The next three picks will use it.</p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {FAILURE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => findPicks(option.value)}
                className="rounded-2xl border border-white/10 bg-white/5 px-3 py-3 text-sm font-medium text-zinc-200 hover:bg-white/10 cursor-pointer"
              >
                {option.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={resetFlow} className="w-full py-2 text-sm text-zinc-500 hover:text-zinc-300 cursor-pointer">
            Change preferences instead
          </button>
        </div>
      )}

      {finalPick && (
        <FinalChoice
          pick={finalPick}
          onOpenDetails={() => setDetailPick(finalPick)}
          onReject={() => {
            setSelectedPick(null);
            rejectPick(finalPick);
          }}
          onStartOver={resetFlow}
        />
      )}

      {loading && (
        <div className="space-y-4" aria-label="Finding three recommendations" aria-busy="true">
          {!picks?.length && <div className="h-5 w-40 animate-pulse rounded bg-white/5" />}
          {[...Array(Math.max(0, 3 - (picks?.length ?? 0)))].map((_, i) => <div key={i} className="h-44 animate-pulse rounded-[24px] border border-white/8 bg-zinc-900" />)}
        </div>
      )}

      {ratingModal && (
        <RatingModal
          pick={ratingModal}
          colors={colors}
          onClose={() => setRatingModal(null)}
          onSubmit={() => {
            rejectPick(ratingModal);
            setRatingModal(null);
          }}
        />
      )}

      {detailPick && (
        <TitleDetailDialog
          title={detailPick.title}
          onClose={() => setDetailPick(null)}
        />
      )}
    </div>
  );
}

function RecommendCard({ pick, colors, accent, comparing, kept, onKeep, onReject, onChoose, onAlreadyWatched, onOpenDetails }: {
  pick: Recommendation;
  colors: { artem: string; alexa: string };
  accent: string;
  comparing: boolean;
  kept: boolean;
  onKeep: () => void;
  onReject: () => void;
  onChoose: () => void;
  onAlreadyWatched: () => void;
  onOpenDetails: () => void;
}) {
  const meta = SLOT_META[pick.slot];
  const isDiscovery = pick.titleId.startsWith("discovery-");
  const { openTrailer, trailerLoading, trailerError } = useTrailer({
    tmdbId: pick.title.tmdbId,
    type: pick.title.type,
    knownKey: pick.trailerKey,
  });
  const [open, setOpen] = useState(false);

  const slotColor =
    meta.colorKey === "artem" ? colors.artem :
    meta.colorKey === "alexa" ? colors.alexa :
    meta.colorKey === "accent" ? accent :
    meta.colorKey;

  return (
    <div
      className="rounded-[24px] border overflow-hidden"
      style={{ borderColor: hexAlpha(slotColor, kept ? 0.55 : 0.2), backgroundColor: hexAlpha(slotColor, kept ? 0.11 : 0.06) }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full gap-3.5 p-4 text-left cursor-pointer"
      >
        <div className="h-24 w-16 shrink-0 overflow-hidden rounded-lg bg-zinc-800">
          {pick.title.posterPath
            ? <Image src={`${POSTER_BASE}${pick.title.posterPath}`} alt="" width={64} height={96} className="h-full w-full object-cover" />
            : <div className="flex h-full w-full items-center justify-center text-[10px] text-zinc-600">No poster</div>}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: slotColor }}>
                {meta.label}
                {isDiscovery && <span className="ml-1.5 font-medium normal-case tracking-normal text-zinc-500">· New find</span>}
              </span>
              <h3 className="mt-0.5 text-balance text-[15px] font-semibold leading-tight text-zinc-50">
                {pick.title.title}
                {pick.title.year && <span className="ml-1.5 text-sm font-normal text-zinc-500">{pick.title.year}</span>}
              </h3>
            </div>
            <ScoreBadge rating={pick.tmdbRating} />
          </div>
          <p className="mt-1 truncate text-[12px] text-zinc-500">
            {[pick.title.runtime ? `${pick.title.runtime} min` : null, ...pick.title.genres.slice(0, 2)].filter(Boolean).join(" · ")}
          </p>
          <p className="truncate text-[12px] text-zinc-400">
            {pick.providerKind
              ? `${PROVIDER_KIND_LABEL[pick.providerKind]} ${pick.providers.slice(0, 2).join(" · ")}`
              : "Not available in the US right now"}
          </p>
          <p className={`mt-1.5 text-pretty text-[13px] leading-snug text-zinc-300 ${open ? "" : "line-clamp-2"}`}>{pick.whyTonight}</p>
        </div>
      </button>

      {open && (
        <div className="space-y-3 px-4 pb-4 -mt-1">
          <p className="text-pretty text-[13px] leading-snug text-zinc-500">Watch out: {pick.whyMiss}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px]">
            <span><span className="text-zinc-500">Artem </span><span className={FIT_COLORS[pick.artemFit]}>{FIT_ICONS[pick.artemFit]}</span></span>
            <span><span className="text-zinc-500">Alexa </span><span className={FIT_COLORS[pick.alexaFit]}>{FIT_ICONS[pick.alexaFit]}</span></span>
            {pick.tmdbRating !== null && <span className="text-zinc-500 tabular-nums">{formatRatingCount(pick.tmdbRatingCount)} TMDB ratings</span>}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 whitespace-nowrap text-sm">
            <button type="button" onClick={onOpenDetails} className="text-zinc-400 hover:text-zinc-100 cursor-pointer">Details</button>
            {pick.watchUrl && <a href={pick.watchUrl} target="_blank" rel="noreferrer" className="text-zinc-400 hover:text-zinc-100">Where to watch ↗</a>}
            <button type="button" onClick={onAlreadyWatched} className="text-zinc-400 hover:text-zinc-100 cursor-pointer">Already watched</button>
          </div>
        </div>
      )}
      {trailerError && <p className="px-4 pb-3 text-xs text-red-400" role="status">{trailerError}</p>}

      <div className="flex divide-x divide-white/6 border-t border-white/6">
        <ActionBtn onClick={openTrailer} className="a-text">{trailerLoading ? "Finding..." : "Trailer ↗"}</ActionBtn>
        <ActionBtn onClick={comparing ? onChoose : onKeep} className={kept ? "a-text" : "text-zinc-200"}>
          {comparing ? "Choose this" : kept ? "Kept ✓" : "Keep"}
        </ActionBtn>
        <ActionBtn onClick={onReject}>Not tonight</ActionBtn>
      </div>
    </div>
  );
}

/** TMDB score, tinted by how strong it is. Picks are ranked on this. */
function ScoreBadge({ rating }: { rating: number | null }) {
  if (rating === null) return <span className="shrink-0 rounded-lg bg-white/5 px-1.5 py-0.5 text-[11px] text-zinc-500">New</span>;
  const tone = rating >= 7.8 ? "bg-emerald-400/15 text-emerald-300" : rating >= 7 ? "bg-white/10 text-zinc-100" : "bg-white/5 text-zinc-400";
  return (
    <span className={`shrink-0 rounded-lg px-1.5 py-0.5 text-[13px] font-semibold tabular-nums ${tone}`} title="TMDB score">
      {rating.toFixed(1)}
    </span>
  );
}

function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div>
      <span className="text-[11px] font-medium uppercase tracking-widest text-zinc-500">{label}</span>
      <div role="radiogroup" aria-label={label} className="mt-1.5 flex rounded-full bg-white/5 p-1">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={`min-w-0 flex-1 truncate rounded-full px-1.5 py-2 text-[12px] font-medium transition-colors cursor-pointer ${
              value === o.value ? "a-bg text-black" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function ChipGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="text-[11px] font-medium uppercase tracking-widest text-zinc-500">{label}</span>
      <div className="mt-2 flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function FinalChoice({ pick, onOpenDetails, onReject, onStartOver }: {
  pick: Recommendation;
  onOpenDetails: () => void;
  onReject: () => void;
  onStartOver: () => void;
}) {
  const { openTrailer, trailerLoading, trailerError } = useTrailer({ tmdbId: pick.title.tmdbId, type: pick.title.type, knownKey: pick.trailerKey });
  const [saved, setSaved] = useState(false);

  async function saveToWatchlist() {
    await fetch("/api/watchlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tmdbId: pick.title.tmdbId, type: pick.title.type }),
    });
    setSaved(true);
  }

  return (
    <section className="overflow-hidden rounded-[24px] border border-white/10 bg-zinc-900">
      <div className="p-5 text-center">
        <p className="text-sm font-medium a-text">Tonight&apos;s choice</p>
        <h2 className="mt-1 text-balance text-2xl font-semibold text-zinc-50">{pick.title.title}</h2>
        <p className="mt-2 text-sm text-zinc-400 tabular-nums">
          {[pick.title.year, pick.title.runtime ? `${pick.title.runtime} min` : null].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-1 text-sm text-zinc-300">
          {pick.providerKind
            ? `${PROVIDER_KIND_LABEL[pick.providerKind]} ${pick.providers.slice(0, 3).join(", ")}`
            : "Not available to stream, rent, or buy in the US right now"}
        </p>
      </div>
      {pick.title.posterPath && (
        <div className="mx-auto h-60 w-40 overflow-hidden rounded-lg bg-zinc-800">
          <Image src={`${POSTER_BASE}${pick.title.posterPath}`} alt={pick.title.title} width={160} height={240} className="h-full w-full object-cover" />
        </div>
      )}
      <div className="space-y-3 p-5">
        {pick.watchUrl ? (
          <a href={pick.watchUrl} target="_blank" rel="noreferrer" className="block w-full rounded-full a-bg py-3.5 text-center text-sm font-semibold text-black hover:opacity-90">
            Where to watch ↗
          </a>
        ) : (
          <p className="rounded-2xl bg-white/5 px-4 py-3 text-center text-sm text-zinc-400">No watch link found.</p>
        )}
        <button type="button" onClick={openTrailer} disabled={trailerLoading} className="w-full rounded-full border border-white/10 py-3 text-sm font-medium text-zinc-200 hover:bg-white/5 disabled:opacity-50 cursor-pointer">
          {trailerLoading ? "Finding trailer..." : "Watch trailer ↗"}
        </button>
        {trailerError && <p className="text-center text-xs text-red-400" role="status">{trailerError}</p>}
        <div className="flex flex-wrap justify-center gap-x-5 gap-y-3 pt-1 text-sm">
          <button type="button" onClick={onOpenDetails} className="text-zinc-400 hover:text-zinc-200 cursor-pointer">Details</button>
          {pick.titleId.startsWith("discovery-") && (
            <button type="button" onClick={saveToWatchlist} disabled={saved} className="text-zinc-400 hover:text-zinc-200 disabled:text-emerald-400 cursor-pointer">
              {saved ? "Saved" : "Save to watchlist"}
            </button>
          )}
          <button type="button" onClick={onReject} className="text-zinc-400 hover:text-zinc-200 cursor-pointer">Not tonight</button>
          <button type="button" onClick={onStartOver} className="text-zinc-400 hover:text-zinc-200 cursor-pointer">Start over</button>
        </div>
      </div>
    </section>
  );
}

function formatRatingCount(count: number) {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(count);
}

function RatingModal({ pick, colors, onClose, onSubmit }: {
  pick: Recommendation;
  colors: { artem: string; alexa: string };
  onClose: () => void;
  onSubmit: () => void;
}) {
  const [artemScore, setArtemScore] = useState<Score | null>(null);
  const [alexaScore, setAlexaScore] = useState<Score | null>(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit() {
    setSaving(true);
    let titleId = pick.titleId;

    // For discovery picks, create the title in DB first
    if (titleId.startsWith("discovery-")) {
      const res = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tmdbId: pick.title.tmdbId, type: pick.title.type }),
      });
      const data = await res.json();
      titleId = data.entry?.titleId ?? titleId;
    }

    // Log to history
    await fetch("/api/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        titleId,
        watchedBy: "both",
        together: true,
        notes: notes || undefined,
        ...(artemScore !== null && { artemRating: { score: artemScore, note: notes || undefined } }),
        ...(alexaScore !== null && { alexaRating: { score: alexaScore, note: notes || undefined } }),
      }),
    });
    setSaving(false);
    onSubmit();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-lg mx-4 mb-0 sm:mb-0 rounded-t-[24px] sm:rounded-[24px] border border-white/10 bg-zinc-900 overflow-hidden">
        <div className="p-5 space-y-4">
          <div className="flex items-center gap-4">
            {pick.title.posterPath && (
              <div className="shrink-0 w-16 h-24 rounded-lg overflow-hidden bg-zinc-800">
                <Image src={`${POSTER_BASE}${pick.title.posterPath}`} alt={pick.title.title} width={64} height={96} className="object-cover w-full h-full" />
              </div>
            )}
            <div>
              <p className="text-[11px] text-zinc-500 uppercase tracking-widest">Already watched</p>
              <h3 className="text-[15px] font-semibold text-zinc-50">{pick.title.title}</h3>
            </div>
          </div>

          <RatingRow person="Artem" color={colors.artem} score={artemScore} onScore={setArtemScore} />
          <RatingRow person="Alexa" color={colors.alexa} score={alexaScore} onScore={setAlexaScore} />

          <textarea
            placeholder="Quick notes (optional)"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className="w-full rounded-2xl border border-white/8 bg-white/5 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-600 outline-none focus:a-border-50 transition-colors resize-none"
          />
        </div>
        <div className="flex border-t border-white/6 divide-x divide-white/6">
          <button onClick={onClose} className="flex-1 py-4 text-sm font-medium text-zinc-500 cursor-pointer hover:bg-white/5 transition-colors">Cancel</button>
          <button
            onClick={submit}
            disabled={saving || (artemScore === null && alexaScore === null)}
            className="flex-1 py-4 text-sm font-semibold a-text cursor-pointer hover:bg-white/5 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

function RatingRow({ person, color, score, onScore }: {
  person: string;
  color: string;
  score: Score | null;
  onScore: (s: Score) => void;
}) {
  return (
    <div className="space-y-2">
      <span className="text-[11px] font-medium" style={{ color }}>{person}</span>
      <div className="flex gap-2">
        {SCORE_OPTIONS.map((opt) => {
          const active = score === opt.value;
          return (
            <button
              key={opt.value}
              onClick={() => onScore(opt.value)}
              className={active
                ? "flex-1 rounded-2xl border py-3 text-center transition-all active:scale-95 cursor-pointer"
                : "flex-1 rounded-2xl border border-white/10 bg-white/5 hover:border-white/20 py-3 text-center transition-all active:scale-95 cursor-pointer"
              }
              style={active ? { borderColor: hexAlpha(color, 0.5), backgroundColor: hexAlpha(color, 0.15) } : undefined}
            >
              <div className="text-lg">{opt.emoji}</div>
              <div className="text-[10px] text-zinc-400 mt-0.5">{opt.label}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Chip({ active, accent, onClick, children }: { active: boolean; accent: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={active
        ? "rounded-full border px-4 py-2 text-[13px] font-medium transition-all active:scale-95 cursor-pointer"
        : "rounded-full border border-white/10 bg-white/5 text-zinc-400 hover:border-white/20 hover:text-zinc-300 px-4 py-2 text-[13px] font-medium transition-all active:scale-95 cursor-pointer"
      }
      style={active ? { borderColor: hexAlpha(accent, 0.5), backgroundColor: hexAlpha(accent, 0.15), color: accent } : undefined}
    >
      {children}
    </button>
  );
}

function ActionBtn({ onClick, children, className = "text-zinc-400" }: { onClick: () => void; children: React.ReactNode; className?: string }) {
  return (
    <button onClick={onClick} className={`flex-1 py-3.5 text-[13px] font-medium transition-colors hover:bg-white/5 active:bg-white/10 cursor-pointer ${className}`}>
      {children}
    </button>
  );
}
