"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useUser } from "@/components/providers";
import { Chip, ENERGY_OPTIONS, MOODS, TIME_OPTIONS, TonightPicker, TYPE_OPTIONS, VIBES } from "@/components/tonight-picker";
import { sessionContext, type PersonPrefs, type WatchSessionData } from "@/lib/types";

const EMPTY_PREFS: PersonPrefs = { energy: null, moods: [], vibe: [], veto: "" };
const NAMES = { artem: "Artem", alexa: "Alexa" } as const;
type Me = keyof typeof NAMES;

export function TogetherSession({ code }: { code: string }) {
  const { user, setUser, accent, colors } = useUser();
  const [session, setSession] = useState<WatchSessionData | null>(null);
  const [missing, setMissing] = useState(false);
  const [prefs, setPrefs] = useState<PersonPrefs>(EMPTY_PREFS);
  const [editing, setEditing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const me: Me | null = user === "artem" || user === "alexa" ? user : null;
  const other: Me | null = me === "artem" ? "alexa" : me === "alexa" ? "artem" : null;
  const bothAnswered = !!session?.artem && !!session?.alexa;

  // Keep the session fresh: who has answered, and answer changes from the other phone.
  useEffect(() => {
    let stopped = false;
    async function poll() {
      while (!stopped) {
        try {
          const res = await fetch(`/api/sessions/${code}`, { cache: "no-store" });
          if (res.status === 404) {
            setMissing(true);
            return;
          }
          if (res.ok) setSession(((await res.json()) as { session: WatchSessionData }).session);
        } catch {
          // offline for a moment; try again
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    void poll();
    return () => {
      stopped = true;
    };
  }, [code]);

  // Show my saved answers once (eg. after a reload), and skip the form if I already answered.
  const [loadedMine, setLoadedMine] = useState(false);
  if (session && me && !loadedMine) {
    setLoadedMine(true);
    if (session[me]) {
      setPrefs(session[me]!);
      setEditing(false);
    }
  }

  async function submit() {
    if (!me) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${code}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ person: me, prefs }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save");
      setSession(data.session);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  async function share() {
    const url = `${window.location.origin}/together/${code}`;
    try {
      if (navigator.share) await navigator.share({ title: "Pick something to watch", text: `Join with code ${code}`, url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      // share sheet dismissed
    }
  }

  const changeAnswers = useCallback(() => setEditing(true), []);
  // A new round (either person changed answers) remounts the picker so it finds new picks.
  const roundKey = JSON.stringify([session?.artem, session?.alexa]);
  const pickerSession = useMemo(
    () => (session && bothAnswered ? { code: session.code, ctx: sessionContext(session), onChangeAnswers: changeAnswers } : null),
    // roundKey captures the parts of the session that matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roundKey, bothAnswered, changeAnswers],
  );

  if (missing) {
    return (
      <div className="mx-auto max-w-lg px-4 py-6 space-y-4">
        <h1 className="text-2xl font-semibold">Session not found</h1>
        <p className="text-sm text-zinc-400">Code {code} doesn&apos;t exist or has expired (sessions last 6 hours).</p>
        <Link href="/" className="inline-block rounded-full a-bg px-5 py-3 text-sm font-semibold text-black">Start over</Link>
      </div>
    );
  }

  if (pickerSession && !editing) return <TonightPicker key={roundKey} session={pickerSession} />;

  const typeLabel = TYPE_OPTIONS.find((o) => o.value === session?.mediaType)?.label ?? "Any";
  const timeLabel = TIME_OPTIONS.find((o) => o.value === session?.time)?.label ?? "No limit";

  return (
    <div className="mx-auto max-w-lg px-4 py-6 space-y-5">
      <div>
        <h1 className="text-balance text-2xl font-semibold">Tonight, together</h1>
        <p className="mt-0.5 text-sm text-zinc-400">Each of you answers on your own phone.</p>
      </div>

      <div className="rounded-[24px] border border-white/8 bg-zinc-900 p-5 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-widest text-zinc-500">Session code</p>
            <p className="mt-1 font-mono text-3xl font-semibold tracking-[0.3em] text-zinc-50">{code}</p>
          </div>
          <button type="button" onClick={share} className="rounded-full border border-white/10 px-4 py-2.5 text-sm text-zinc-200 hover:bg-white/5 cursor-pointer">
            {copied ? "Link copied" : "Share link"}
          </button>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {(["artem", "alexa"] as const).map((p) => (
            <span key={p} className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: session?.[p] ? colors[p] : "#52525b" }} />
              <span className={session?.[p] ? "text-zinc-200" : "text-zinc-500"}>
                {NAMES[p]} {session?.[p] ? "answered" : "hasn't answered"}
              </span>
            </span>
          ))}
        </div>
        <p className="text-xs text-zinc-500">Shared: {typeLabel} · {timeLabel}</p>
      </div>

      {!me ? (
        <div className="rounded-[24px] border border-white/8 bg-zinc-900 p-5 space-y-3">
          <p className="text-sm font-medium text-zinc-200">Who&apos;s on this phone?</p>
          <div className="flex gap-2">
            {(["artem", "alexa"] as const).map((p) => (
              <Chip key={p} active={false} accent={accent} onClick={() => setUser(p)}>
                I&apos;m {NAMES[p]}
              </Chip>
            ))}
          </div>
        </div>
      ) : editing ? (
        <div className="rounded-[24px] border border-white/8 bg-zinc-900 p-5 space-y-5">
          <div className="flex items-baseline justify-between">
            <p className="text-sm font-medium text-zinc-200">{NAMES[me]}&apos;s answers</p>
            <button type="button" onClick={() => setUser(other!)} className="text-xs text-zinc-500 hover:text-zinc-300 cursor-pointer">
              Not {NAMES[me]}?
            </button>
          </div>
          <div>
            <span className="text-[11px] font-medium uppercase tracking-widest text-zinc-500">Energy</span>
            <div className="mt-2 flex gap-2">
              {ENERGY_OPTIONS.map(({ value, label }) => (
                <Chip key={value} active={prefs.energy === value} accent={accent} onClick={() => setPrefs((p) => ({ ...p, energy: p.energy === value ? null : value }))}>
                  {label}
                </Chip>
              ))}
            </div>
          </div>
          <div>
            <span className="text-[11px] font-medium uppercase tracking-widest text-zinc-500">Mood</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {MOODS.map((m) => (
                <Chip key={m} active={prefs.moods.includes(m)} accent={accent} onClick={() => setPrefs((p) => ({ ...p, moods: p.moods.includes(m) ? p.moods.filter((x) => x !== m) : [...p.moods, m] }))}>
                  {m}
                </Chip>
              ))}
            </div>
          </div>
          <div>
            <span className="text-[11px] font-medium uppercase tracking-widest text-zinc-500">Vibe</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {VIBES.map((v) => (
                <Chip key={v} active={prefs.vibe.includes(v)} accent={accent} onClick={() => setPrefs((p) => ({ ...p, vibe: p.vibe.includes(v) ? p.vibe.filter((x) => x !== v) : [...p.vibe, v] }))}>
                  {v}
                </Chip>
              ))}
            </div>
          </div>
          <input
            type="text"
            placeholder="My hard veto (eg. nothing scary)"
            value={prefs.veto}
            maxLength={200}
            onChange={(e) => setPrefs((p) => ({ ...p, veto: e.target.value }))}
            className="w-full rounded-[50px] border border-white/8 bg-white/5 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-600 outline-none focus:a-border-50"
          />
          {error && <p className="text-sm text-red-400" role="status">{error}</p>}
          <button
            type="button"
            onClick={submit}
            disabled={saving}
            className="w-full rounded-full a-bg py-3.5 text-[15px] font-semibold text-black hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {saving ? "Saving..." : bothAnswered || (other && session?.[other]) ? "Done, find picks" : "Done"}
          </button>
        </div>
      ) : (
        <div className="rounded-[24px] border border-white/8 bg-zinc-900 p-5 space-y-3 text-center" aria-live="polite">
          <p className="text-sm text-zinc-200">
            {other && !session?.[other] ? `Waiting for ${NAMES[other]}...` : "Finding picks..."}
          </p>
          {other && !session?.[other] && <p className="text-xs text-zinc-500">Send them the link or code {code}. Picks appear on both phones.</p>}
          <button type="button" onClick={() => setEditing(true)} className="text-sm text-zinc-500 hover:text-zinc-300 cursor-pointer">
            Change my answers
          </button>
        </div>
      )}
    </div>
  );
}
