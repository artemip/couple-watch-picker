import { NextRequest, NextResponse } from "next/server";
import { getTrailerKey } from "@/lib/tmdb";

export async function GET(req: NextRequest) {
  const tmdbId = Number(req.nextUrl.searchParams.get("tmdbId"));
  const type = req.nextUrl.searchParams.get("type") as "movie" | "tv" | null;

  if (!tmdbId || (type !== "movie" && type !== "tv")) {
    return NextResponse.json({ error: "tmdbId and type=movie|tv required" }, { status: 400 });
  }

  try {
    const youtubeKey = await getTrailerKey(type, tmdbId);
    return NextResponse.json({ youtubeKey });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
