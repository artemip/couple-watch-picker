"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { POSTER_BASE } from "@/lib/tmdb";
import { useTrailer } from "@/lib/use-trailer";
import { PROVIDER_KIND_LABEL, type ProviderKind, type TitleData } from "@/lib/types";

interface CurrentDetails extends TitleData {
  providers: string[];
  providerKind: ProviderKind | null;
  watchUrl: string | null;
}

interface DetailsResponse {
  details?: Omit<CurrentDetails, "id">;
  error?: string;
}

interface Props {
  title: TitleData;
  onClose: () => void;
  afterContent?: ReactNode;
  footer?: ReactNode;
  showTrailer?: boolean;
}

export function TitleDetailDialog({
  title,
  onClose,
  afterContent,
  footer,
  showTrailer = true,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [details, setDetails] = useState<CurrentDetails>({
    ...title,
    providers: [],
    providerKind: null,
    watchUrl: null,
  });
  const [detailsLoading, setDetailsLoading] = useState(true);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const { openTrailer, trailerLoading, trailerError } = useTrailer({
    tmdbId: title.tmdbId,
    type: title.type,
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      tmdbId: String(title.tmdbId),
      type: title.type,
    });

    fetch(`/api/title-details?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json() as DetailsResponse;
        if (!response.ok || !data.details) {
          throw new Error(data.error ?? "Could not load title details");
        }
        return data.details;
      })
      .then((freshDetails) => {
        setDetails({ ...freshDetails, id: title.id });
        setDetailsLoading(false);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setDetailsError("Some current details could not be loaded.");
        setDetailsLoading(false);
      });

    return () => controller.abort();
  }, [title.id, title.tmdbId, title.type]);

  const roleLabel = details.type === "tv" ? "Creator" : "Director";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="title-detail-heading"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-transparent p-0 text-zinc-100 open:flex sm:items-center sm:justify-center sm:p-4 backdrop:bg-black/70"
    >
      <div className="flex h-dvh w-full flex-col bg-zinc-950 sm:h-auto sm:max-h-[90vh] sm:max-w-lg sm:rounded-[24px] sm:border sm:border-white/10 sm:bg-zinc-900">
        <header className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5 sm:pt-4">
          <p className="text-sm font-medium text-zinc-400">Details</p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close details"
            className="flex size-10 cursor-pointer items-center justify-center rounded-full text-zinc-400 hover:bg-white/5 hover:text-zinc-100"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-5">
          <div className="space-y-6">
            <section className="flex gap-4">
              <div className="h-[168px] w-28 shrink-0 overflow-hidden rounded-lg bg-zinc-800">
                {details.posterPath ? (
                  <Image
                    src={`${POSTER_BASE}${details.posterPath}`}
                    alt={details.title}
                    width={112}
                    height={168}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-xs text-zinc-600">No poster</div>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-3">
                <div>
                  <h2 id="title-detail-heading" className="text-balance text-xl font-semibold leading-tight text-zinc-50">
                    {details.title}
                  </h2>
                  <div className="mt-1 flex flex-wrap gap-x-2 text-sm text-zinc-500 tabular-nums">
                    {details.year && <span>{details.year}</span>}
                    {details.runtime && <span>{details.runtime} min</span>}
                    <span>{details.type === "tv" ? "TV show" : "Movie"}</span>
                  </div>
                </div>

                {details.directors.length > 0 && (
                  <div>
                    <p className="text-xs text-zinc-500">{roleLabel}</p>
                    <p className="text-sm text-zinc-200">{details.directors.join(", ")}</p>
                  </div>
                )}

                {details.genres.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {details.genres.map((genre) => (
                      <span key={genre} className="rounded-full bg-white/5 px-2.5 py-1 text-xs text-zinc-400">
                        {genre}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {details.summary && (
              <section>
                <h3 className="mb-1.5 text-xs font-medium text-zinc-500">Overview</h3>
                <p className="text-pretty text-sm leading-relaxed text-zinc-300">{details.summary}</p>
              </section>
            )}

            {details.cast.length > 0 && (
              <section>
                <h3 className="mb-1.5 text-xs font-medium text-zinc-500">Cast</h3>
                <p className="text-pretty text-sm leading-relaxed text-zinc-300">
                  {details.cast.slice(0, 10).join(", ")}
                </p>
              </section>
            )}

            <section>
              <h3 className="mb-2 text-xs font-medium text-zinc-500">
                {details.providerKind ? `${PROVIDER_KIND_LABEL[details.providerKind]} (US)` : "Where to watch (US)"}
              </h3>
              {detailsLoading ? (
                <div className="flex gap-2" aria-label="Loading streaming providers">
                  <div className="h-7 w-20 animate-pulse rounded-full bg-white/5" />
                  <div className="h-7 w-24 animate-pulse rounded-full bg-white/5" />
                </div>
              ) : details.providers.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {details.providers.map((provider) => (
                    <span key={provider} className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-zinc-300">
                      {provider}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-zinc-500">Not available to stream, rent, or buy in the US right now.</p>
              )}
              {!detailsLoading && details.watchUrl && (
                <a href={details.watchUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs text-zinc-400 underline underline-offset-2 hover:text-zinc-200">
                  All options and links ↗
                </a>
              )}
              {detailsError && <p className="mt-2 text-xs text-red-400" role="status">{detailsError}</p>}
            </section>

            {afterContent}
          </div>
        </div>

        {(showTrailer || footer) && (
          <footer className="shrink-0 space-y-2 border-t border-white/10 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:pb-4">
            {showTrailer && (
              <>
                <button
                  type="button"
                  onClick={openTrailer}
                  disabled={trailerLoading}
                  className="w-full cursor-pointer rounded-full border border-white/10 bg-white/5 py-3 text-sm font-semibold text-zinc-200 hover:bg-white/10 disabled:cursor-wait disabled:text-zinc-600"
                >
                  {trailerLoading ? "Finding trailer..." : "Watch trailer ↗"}
                </button>
                {trailerError && <p className="text-center text-xs text-red-400" role="status">{trailerError}</p>}
              </>
            )}
            {footer}
          </footer>
        )}
      </div>
    </dialog>
  );
}
