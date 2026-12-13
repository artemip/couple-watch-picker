/**
 * Does the recommender understand your taste? Offline check against your own ratings.
 *
 * For each fold: hide 12 titles you both rated (6 you both liked, 6 at least one
 * of you disliked), build the taste section from the remaining ratings, and ask
 * the model to rank the hidden 12 for watching together. Score = share of
 * (liked, disliked) pairs ranked the right way round (0.5 = coin flip, 1 = perfect).
 *
 * Run: npx tsx scripts/eval-taste.ts [folds=4]
 * Costs a few cents per run (one Sonnet call per fold per variant).
 */
import { config } from "dotenv";
config({ path: ".env.local" });
import pg from "pg";
import Anthropic from "@anthropic-ai/sdk";
import { tasteProfile, type RatedTitle } from "../src/lib/recommend-prompt";

const MODEL = "claude-sonnet-5-5";
const FOLDS = Number(process.argv[2] ?? 4);
const PER_SIDE = 6;

/** The taste section production used before this change (copied verbatim), as the baseline. */
function legacyTaste(list: RatedTitle[]) {
  const one = (rows: RatedTitle[]) => {
    if (rows.length === 0) return "No ratings yet.";
    const fmt = (r: RatedTitle) => {
      const extras = [...r.tags.slice(0, 2), r.note?.slice(0, 60)].filter(Boolean).join("; ");
      return extras ? `${r.title.title} (${extras})` : r.title.title;
    };
    const loved = rows.filter((r) => r.score === 2);
    const liked = rows.filter((r) => r.score === 1);
    const disliked = rows.filter((r) => (r.score ?? 0) < 0);
    const genreCounts: Record<string, number> = {};
    for (const r of rows) for (const g of r.title.genres) genreCounts[g] = (genreCounts[g] ?? 0) + (r.score ?? 0);
    const ranked = Object.entries(genreCounts).sort((a, b) => b[1] - a[1]);
    const lines: string[] = [];
    if (loved.length) lines.push(`Loved: ${loved.slice(0, 15).map(fmt).join(", ")}`);
    if (liked.length) lines.push(`Liked: ${liked.slice(0, 12).map(fmt).join(", ")}`);
    if (disliked.length) lines.push(`Disliked: ${disliked.slice(0, 10).map(fmt).join(", ")}`);
    const top = ranked.filter(([, n]) => n > 0).slice(0, 5).map(([g]) => g);
    const bottom = ranked.filter(([, n]) => n < 0).slice(-3).map(([g]) => g);
    if (top.length) lines.push(`Favorite genres: ${top.join(", ")}`);
    if (bottom.length) lines.push(`Least favorite genres: ${bottom.join(", ")}`);
    return lines.join("\n");
  };
  return `ARTEM'S TASTE:\n${one(list.filter((r) => r.person === "artem"))}\n\nALEXA'S TASTE:\n${one(list.filter((r) => r.person === "alexa"))}`;
}

interface Variant {
  name: string;
  taste: (r: RatedTitle[]) => string;
  thinking: boolean;
}

const VARIANTS: Variant[] = [
  { name: "current (legacy taste, no thinking)", taste: legacyTaste, thinking: false },
  { name: "new taste, no thinking", taste: tasteProfile, thinking: false },
  { name: "new taste, low-effort thinking", taste: tasteProfile, thinking: true },
];

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

function sample<T>(arr: T[], n: number, rand: () => number) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

async function main() {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const { rows } = await db.query(`
    select r.person, r.score, r."wouldRewatch", r.tags, r.note, t."tmdbId", t.title, t.year, t.genres
    from "Rating" r join "Title" t on t.id = r."titleId" where r.score is not null`);
  await db.end();

  const ratings: RatedTitle[] = rows.map((r) => ({
    person: r.person,
    score: r.score,
    wouldRewatch: r.wouldRewatch,
    tags: r.tags,
    note: r.note,
    title: { tmdbId: r.tmdbId, title: r.title, year: r.year, genres: r.genres },
  }));

  // Titles both rated, labeled for "together".
  const byTitle = new Map<number, { title: string; year: number | null; scores: Record<string, number> }>();
  for (const r of ratings) {
    const row = byTitle.get(r.title.tmdbId) ?? { title: r.title.title, year: r.title.year, scores: {} };
    row.scores[r.person] = r.score!;
    byTitle.set(r.title.tmdbId, row);
  }
  const both = [...byTitle.entries()].filter(([, v]) => v.scores.artem !== undefined && v.scores.alexa !== undefined);
  const pos = both.filter(([, v]) => v.scores.artem > 0 && v.scores.alexa > 0).map(([id]) => id);
  const neg = both.filter(([, v]) => v.scores.artem < 0 || v.scores.alexa < 0).map(([id]) => id);
  console.log(`${ratings.length} ratings; ${both.length} rated by both: ${pos.length} both liked, ${neg.length} at least one disliked\n`);

  const client = new Anthropic();
  const results: Record<string, number[]> = Object.fromEntries(VARIANTS.map((v) => [v.name, []]));

  for (let f = 0; f < FOLDS; f++) {
    const rand = rng(1000 + f);
    const heldPos = sample(pos, PER_SIDE, rand);
    const heldNeg = sample(neg, PER_SIDE, rand);
    const held = sample([...heldPos, ...heldNeg], heldPos.length + heldNeg.length, rand);
    const heldSet = new Set(held);
    const visible = ratings.filter((r) => !heldSet.has(r.title.tmdbId));
    const handles = held.map((id, i) => ({ id, handle: `T${i + 1}`, t: byTitle.get(id)! }));

    for (const v of VARIANTS) {
      const prompt = `You pick what Artem and Alexa, a couple, watch together. They are selective.

THEIR RATINGS:
${v.taste(visible)}

Rank these ${handles.length} titles from most to least likely that BOTH of them would enjoy watching together. A dislike from either one is a failure.
${handles.map((h) => `- ${h.handle}: ${h.t.title}${h.t.year ? ` (${h.t.year})` : ""}`).join("\n")}

Reply with only a JSON array of all ${handles.length} handles, best first, e.g. ["T3","T1",...].`;

      const res = await client.messages.create({
        model: MODEL,
        max_tokens: 4000,
        ...(v.thinking
          ? { thinking: { type: "adaptive" }, output_config: { effort: "low" } }
          : { thinking: { type: "between_tools" }, output_config: { effort: "medium" } }),
        messages: [{ role: "user", content: prompt }],
      } as unknown as Anthropic.MessageCreateParamsNonStreaming);
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      const order: string[] = JSON.parse(text.match(/\[[\s\S]*\]/)?.[0] ?? "[]");
      const rank = new Map(order.map((h, i) => [h, i]));
      const posH = handles.filter((h) => heldPos.includes(h.id)).map((h) => h.handle);
      const negH = handles.filter((h) => heldNeg.includes(h.id)).map((h) => h.handle);
      let right = 0;
      let total = 0;
      for (const p of posH) for (const n of negH) {
        total++;
        if ((rank.get(p) ?? 99) < (rank.get(n) ?? 99)) right++;
      }
      const score = right / total;
      results[v.name].push(score);
      console.log(`fold ${f + 1}  ${v.name.padEnd(40)} ${score.toFixed(2)}`);
    }
  }

  console.log("\nmean pairwise accuracy (0.5 = chance):");
  for (const v of VARIANTS) {
    const s = results[v.name];
    console.log(`  ${v.name.padEnd(40)} ${(s.reduce((a, b) => a + b, 0) / s.length).toFixed(3)}  [${s.map((x) => x.toFixed(2)).join(" ")}]`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
