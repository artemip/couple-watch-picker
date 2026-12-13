import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { newCode, serializeSession, SESSION_TTL_MS } from "@/lib/watch-session";

const CreateSchema = z.object({
  mediaType: z.enum(["any", "movie", "tv"]).default("any"),
  time: z.enum(["any", "short", "standard", "episode"]).default("any"),
});

/** Start a two-phone session. Returns its 4-letter code. */
export async function POST(req: NextRequest) {
  const parsed = CreateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  // Free up codes from old sessions.
  await prisma.watchSession.deleteMany({ where: { expiresAt: { lt: new Date() } } });

  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const session = await prisma.watchSession.create({
        data: { code: newCode(), ...parsed.data, expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
      });
      return NextResponse.json({ session: serializeSession(session) }, { status: 201 });
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002") throw err; // unique code collision: try another
    }
  }
  return NextResponse.json({ error: "Could not create a session. Try again." }, { status: 503 });
}
