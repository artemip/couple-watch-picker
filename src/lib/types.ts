export type Person = "artem" | "alexa" | "both";
export type WatchStatus = "active" | "not_tonight" | "vetoed" | "skip";
export type RatingScore = -2 | -1 | 1 | 2;
export type RecommendSlot = "safe" | "artem" | "alexa" | "couple" | "wildcard";
export type EnergyLevel = "low" | "medium" | "high";
export type MediaType = "movie" | "tv" | "any";
export type WatchWith = "together" | "artem_solo" | "alexa_solo";

export interface TitleData {
  id: string;
  tmdbId: number;
  type: string;
  title: string;
  year: number | null;
  posterPath: string | null;
  genres: string[];
  runtime: number | null;
  summary: string | null;
  cast: string[];
  directors: string[];
  popularity: number | null;
}

export interface WatchlistEntryWithTitle {
  id: string;
  status: string;
  addedAt: string;
  title: TitleData;
}

export interface HistoryEntryWithRatings {
  id: string;
  watchedAt: string;
  watchedBy: string;
  together: boolean;
  tags: string[];
  notes: string | null;
  title: TitleData;
  ratings: RatingData[];
}

export interface RatingData {
  id: string;
  person: string;
  score: number | null;
  wouldRewatch: boolean | null;
  tags: string[];
  note: string | null;
}

export interface Recommendation {
  slot: RecommendSlot;
  titleId: string;
  title: TitleData;
  whyTonight: string;
  whyMiss: string;
  artemFit: "great" | "good" | "meh" | "risky";
  alexaFit: "great" | "good" | "meh" | "risky";
  watchTogether: boolean;
  providers: string[];
  providerKind: ProviderKind | null;
  watchUrl: string | null;
  trailerKey: string | null;
  tmdbRating: number | null;
  tmdbRatingCount: number;
}

export type ProviderKind = "stream" | "free" | "rent" | "buy";

export const PROVIDER_KIND_LABEL: Record<ProviderKind, string> = {
  stream: "Streaming on",
  free: "Free on",
  rent: "Rent on",
  buy: "Buy on",
};

/** Events streamed by POST /api/recommend as newline-delimited JSON. */
export type RecommendEvent =
  | { type: "pick"; pick: Recommendation }
  | { type: "done"; count: number }
  | { type: "error"; error: string };

export interface TonightContext {
  energy: EnergyLevel | null;
  moods: string[];
  mediaType: MediaType;
  vibe: string[];
  watchWith: WatchWith;
  veto: string;
}

export type RecommendationFailureReason = "too_long" | "wrong_mood" | "already_seen" | "unavailable";
