# WatchPicker design

A phone-first, dark app for two people deciding what to watch tonight. It should feel calm and quick: one clear action per screen, few words, and nothing that competes with the posters.

## Principles

- **One primary action per screen.** It is the only filled accent button ("Find three picks", "Where to watch"). Everything else is a quiet secondary pill or a text link.
- **Ask little up front.** Who, type, and time are always visible as one-line segmented controls. Mood, vibe, energy, and veto are optional and sit behind a disclosure.
- **Compact first, detail on tap.** Cards show just enough to compare: poster, title, score, runtime and genres, where to watch, and a two-line reason. Tapping a card opens the full reasoning and the less common actions.
- **Quality is visible.** Picks are ranked on TMDB score, so the score is a badge next to the title, not small print.
- **Each person has a color.** The accent follows whoever is using the phone, so both phones feel personal and you can tell whose taste a slot reflects.

## Color

Defined in `src/app/globals.css` (the zinc scale is remapped to these values) and `src/components/providers.tsx`.

| Role | Value | Use |
|---|---|---|
| Canvas | `#1E1E1E` (`zinc-950`) | Page background |
| Surface | `#2C2C2C` (`zinc-900`) | Cards, sheets |
| Elevated | `#383838` (`zinc-800`) | Poster placeholders, raised elements |
| Border | `white/8` to `white/10` | Card and input strokes; `white/6` for internal dividers |
| Text | `zinc-50`, `zinc-300`, `zinc-400`, `zinc-500` | Titles, body, secondary, labels |
| Artem | `#38bdf8` (default, user-editable) | Accent when Artem is using the phone; "Artem" slot |
| Alexa | `#fb7185` (default, user-editable) | Accent when Alexa is using the phone; "Alexa" slot |
| Shared accent | `#fbbf24` | Accent when the phone is set to "both" |
| Success | `emerald-300/400` | Strong scores (7.8+), "Saved" |
| Error | `red-400` on `red-500/10` | Error messages |

Use the accent through the helper classes from `providers.tsx`: `a-bg`, `a-text`, `a-border`, `a-bg-10`, `a-bg-15`, `focus:a-border-50`. Text on `a-bg` is black. Tinted surfaces (slot cards, active chips) use the color at 6–15% alpha with a 20–55% border.

Don't add new hues. If something needs emphasis, use the accent or weight.

## Type

Inter (variable), loaded in `src/app/layout.tsx`.

| Style | Classes |
|---|---|
| Page title | `text-2xl font-semibold` |
| Card title | `text-[15px] font-semibold leading-tight` |
| Body | `text-sm` / `text-[13px]` |
| Meta | `text-[12px] text-zinc-500` |
| Section label | `text-[11px] font-medium uppercase tracking-widest text-zinc-500` |
| Slot label | `text-[10px] font-semibold uppercase tracking-wide`, in the slot color |

Use `tabular-nums` for scores, counts, and runtimes. Use `text-balance` on headings and `text-pretty` on paragraphs.

## Shape

Four radii, nothing else:

| Radius | Use |
|---|---|
| `rounded-full` | Buttons, chips, segmented controls, text inputs |
| `rounded-[24px]` | Cards, sheets, dialogs (`rounded-t-[24px]` for bottom sheets) |
| `rounded-2xl` | Inner panels, textareas, error boxes |
| `rounded-lg` | Posters, badges |

No shadows. Depth comes from surface color and borders.

## Layout

- Single column, `max-w-lg`, `px-4`, `py-6`; sections spaced `space-y-6`, card internals `p-4`/`p-5`.
- Bottom nav on every page. Pages that load data have a `loading.tsx` skeleton built from `page-skeleton.tsx`.
- Touch targets at least 40px tall. Segmented controls must fit 4 options at 375px width, so their labels stay short ("≤ 100 min", "1 episode").

## Components

All in `src/components/`.

- **Segmented** (`tonight-picker.tsx`): label at left, a `white/5` track, and the selected option filled with the accent. Used for single choices with 2–4 options.
- **Chip**: a toggle pill for multi-select (mood, vibe) or optional single-select (energy). Active state is tinted with the accent.
- **Primary button**: `rounded-full a-bg py-3.5 text-[15px] font-semibold text-black`. One per screen.
- **Secondary button**: `rounded-full border border-white/10 py-3 text-sm text-zinc-200 hover:bg-white/5`.
- **Text link**: `text-sm text-zinc-500 hover:text-zinc-300`, for "Change preferences", "Answering on two phones?", and similar.
- **Pick card** (`RecommendCard`): a slot-tinted card with the compact summary as one tap target that expands, and an action row at the bottom (Trailer, Keep / Choose this, Not tonight). Details, where to watch, and "Already watched" live in the expanded area.
- **Score badge** (`ScoreBadge`): TMDB score with one decimal; emerald at 7.8+, neutral at 7+, muted below. "New" when there's no score.
- **Skeletons**: `animate-pulse` blocks shaped like what will load, at the same radius.

## Copy

Short, plain, second person or "we". Name the action on buttons ("Find three picks", "Start a two-phone session"). Errors say what happened and what to do next. Watch the apostrophes in JSX (`&apos;`).
