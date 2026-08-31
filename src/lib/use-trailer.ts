"use client";

import { useState } from "react";

interface TrailerOptions {
  tmdbId: number;
  type: string;
}

export function useTrailer({ tmdbId, type }: TrailerOptions) {
  const [trailerLoading, setTrailerLoading] = useState(false);
  const [trailerError, setTrailerError] = useState<string | null>(null);

  async function openTrailer() {
    if (trailerLoading) return;

    setTrailerError(null);

    const trailerWindow = window.open("about:blank", "_blank");
    if (!trailerWindow) {
      setTrailerError("Allow pop-ups to open the trailer.");
      return;
    }

    trailerWindow.opener = null;
    setTrailerLoading(true);

    try {
      const params = new URLSearchParams({ tmdbId: String(tmdbId), type });
      const response = await fetch(`/api/trailer?${params}`);
      const data = await response.json();

      if (!response.ok) throw new Error("Trailer request failed");

      if (!data.youtubeKey) {
        trailerWindow.close();
        setTrailerError("No trailer is available for this title.");
        return;
      }

      trailerWindow.location.replace(
        `https://www.youtube.com/watch?v=${encodeURIComponent(data.youtubeKey)}`
      );
    } catch {
      trailerWindow.close();
      setTrailerError("Could not open the trailer. Try again.");
    } finally {
      setTrailerLoading(false);
    }
  }

  return { openTrailer, trailerLoading, trailerError };
}
