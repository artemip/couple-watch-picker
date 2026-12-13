import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { normalizeCode, serializeSession } from "@/lib/watch-session";

type Ctx = { params: Promise<{ code: string }> };

async function live(code: string) {
  const s = await prisma.watchSession.findUnique({ where: { code: normalizeCode(code) } });
  return s && s.expiresAt > new Date() ? s : null;
}

export async function GET(_req: NextRequest, { params }: Ctx) {
  const s = await live((await params).code);
  if (!s) return NextResponse.json({ error: "No session with that code, or it has expired." }, { status: 404 });
  return NextResponse.json({ session: serializeSession(s) }, { headers: { "Cache-Control": "no-store" } });
}

const PrefsSchema = z.object({
  energy: z.enum(["low", "medium", "high"]).nullable(),
  moods: z.array(z.string().max(40)).max(12),
  vibe: z.array(z.string().max(40)).max(12),
  veto: z.string().max(200),
});

const AnswerSchema = z.object({
  person: z.enum(["artem", "alexa"]),
  prefs: PrefsSchema,
});

/** Save one person's answers. Changing answers after picks exist starts a new round. */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const s = await live((await params).code);
  if (!s) return NextResponse.json({ error: "No session with that code, or it has expired." }, { status: 404 });
  const parsed = AnswerSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid answers" }, { status: 400 });
  if (s.status === "generating") return NextResponse.json({ error: "Picks are being found. Try again in a moment." }, { status: 409 });

  const { person, prefs } = parsed.data;
  const updated = await prisma.watchSession.update({
    where: { id: s.id },
    data: { [person]: prefs, status: "waiting", picks: [] },
  });
  return NextResponse.json({ session: serializeSession(updated) });
}
