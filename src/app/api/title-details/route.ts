import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getMovie,
  getTv,
  normalizeMovie,
  normalizeTv,
  watchProviders,
} from "@/lib/tmdb";

const DetailsSchema = z.object({
  tmdbId: z.coerce.number().int().positive(),
  type: z.enum(["movie", "tv"]),
});

export async function GET(req: NextRequest) {
  const parsed = DetailsSchema.safeParse({
    tmdbId: req.nextUrl.searchParams.get("tmdbId"),
    type: req.nextUrl.searchParams.get("type"),
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: "tmdbId and type=movie|tv required" },
      { status: 400 }
    );
  }

  try {
    const { tmdbId, type } = parsed.data;
    const raw = type === "movie" ? await getMovie(tmdbId) : await getTv(tmdbId);
    const title = type === "movie"
      ? normalizeMovie(raw as Awaited<ReturnType<typeof getMovie>>)
      : normalizeTv(raw as Awaited<ReturnType<typeof getTv>>);

    return NextResponse.json({
      details: {
        ...title,
        providers: watchProviders(raw),
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Could not load title details" },
      { status: 500 }
    );
  }
}
