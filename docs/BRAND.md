# Director

**You direct. Your AI team delivers.**

Director is a Herdr mod. Use **Director** in the interface and **herdr-director** for the repository.
Keep commands, paths and identifiers exactly as users type them.

## Voice

Write to the person making the call. Start with their goal, name who’s doing the work and give
the next action. One lead coordinates the devs and takes the product decisions you delegate.
Keep a product answer, permission to run a command and approval to merge distinct.

- **Ask a concrete question.** “What should an empty invoice export contain?”
- **Explain the trade-off.** “Keep the headers so spreadsheets recognize the columns. The file will have no invoice rows.”
- **Say what happens next.** “Send your answer to the lead. The push still needs your approval.”

## Mark and artwork

The [open D](../mods/director/brand/Director.svg) frames a forward arrow. Use it at least 16 px wide
with a quarter of its width clear on every side. Tint the [mono mark](../mods/director/brand/Director-mono.svg)
for solid backgrounds. At 16 px and in the 14 px tile of a tab, use the drawings made for these sizes,
[16](../mods/director/brand/Director-mono-16.svg) and [14](../mods/director/brand/Director-mono-14.svg). Use the [graphite icon](../assets/brand/Director-icon.svg) for New tab and the
[wordmark](../assets/brand/Director-wordmark.svg) on dark backgrounds at 136 px or wider.

Use the [1280 × 420 banner](../assets/brand/Director-banner.png) for the repository and announcements.
Save [motion](../assets/brand/Director-motion.svg) for presentations. Reserve the line pattern for the
banner, presentations and decision cards. Keep reading surfaces plain.

## Palette

| Role | Dark | Light |
| --- | --- | --- |
| Workspace · panel · card | `#0D0E10` · `#131416` · `#1C1D20` | `#F3F3F1` · `#FFFFFF` · `#FFFFFF` |
| Text · secondary · muted | `#F2F2F0` · `#B5B7BC` · `#9497A0` | `#1A1B1D` · `#44464B` · `#595C62` |
| Direction and decisions | `#FF7952` | `#A53414` |
| In progress | `#89B5FF` | `#2359A1` |
| Activity and success | `#66DBB0` | `#076448` |
| Waiting | `#F4C36D` | `#795000` |
| Review | `#C5A3FF` | `#6937A4` |
| Error | `#FF8791` | `#AD203B` |

Coral means the user's direction: a decision that waits, the one primary button of a view, the focus ring. Selection is
neutral. Use graphite text on coral primary buttons in both themes. Pair status colors with labels and icons.
Keep each dev’s symbol and number consistent across views, regardless of engine. Use Helvetica Neue
for the interface and Menlo for code, paths, branches and commands. See the [design system](DESIGN.md)
for fallbacks, spacing and interaction details.

The n8n, PostgreSQL, Linear, Model Context Protocol, Discord, Slack and Telegram marks in `mods/director/brand` come from Simple Icons (CC0).
They belong to their owners and only name a connection. Draw them in the text color, never in a brand color.

## Product screenshots

Capture the [Director demo](../CONTRIBUTING.md#pictures) with the stand-in accounts. Keep the
product bar and the open D visible in Overview and Board. Use the actual engine icons on dev
cards. Herdr controls the terminal, tab and palette artwork, so these may differ from the
launcher icon. Preserve the native appearance in screenshots.

Use the dark appearance, and the light one for Settings. The README shows Overview only. The guides use the
other pictures of `docs/screenshots/`. Check that only demo paths,
accounts and ticket data appear.

## Picture for Herdr's gallery

`preview.png` is Director's card in the gallery, where it is about 320 px wide. It is a composed picture, not a screenshot: the open D, the name,
**You ask. Your AI team builds. You decide.** and three pieces cut from `overview.png` and `list.png`.
Its source is [Director-cover.html](../assets/brand/Director-cover.html), and `scripts/cover` makes it again.

- Use the light workspace color as the background, because most cards of the gallery are dark.
- Cut the pieces from `docs/screenshots/`. Never draw a screen.
- Keep every word outside the pieces readable at 320 px: a font size of 100 px or more in the source.
