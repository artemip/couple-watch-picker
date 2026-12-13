import type { WatchSession } from "@/generated/prisma/client";
import type { MediaType, PersonPrefs, Recommendation, SessionStatus, TimeBudget, WatchSessionData } from "@/lib/types";

export const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
// No I, L, O: easy to read aloud and type.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ";

export function newCode() {
  let code = "";
  for (let i = 0; i < 4; i++) code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return code;
}

export function normalizeCode(code: string) {
  return code.trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
}

export function serializeSession(s: WatchSession): WatchSessionData {
  return {
    code: s.code,
    mediaType: s.mediaType as MediaType,
    time: s.time as TimeBudget,
    artem: (s.artem as unknown as PersonPrefs | null) ?? null,
    alexa: (s.alexa as unknown as PersonPrefs | null) ?? null,
    picks: (s.picks as unknown as Recommendation[]) ?? [],
    status: s.status as SessionStatus,
    expiresAt: s.expiresAt.toISOString(),
  };
}
