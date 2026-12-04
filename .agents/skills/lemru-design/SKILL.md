---
name: lemru-design
description: Lemru's design identity and the done-gate for any web UI in apps/web — brand values (set by staff in /admin/appearance), type, spacing, components, the phone rules that keep pages from widening, OpenRouter as reference adapted to the Saudi market, and the Playwright audit to run before calling a page done. Use before building or changing any page, card, table, form or chart.
---

# Lemru design

The owner's standing rules (2026-11-29): pages must look right on a **phone** first, mirror OpenRouter's structure where one exists but be **better** than it, and adapt anything market-specific to Saudi Arabia. Most early pages failed on phones because they were only ever checked at desktop width. This skill exists so that does not happen again.

## 1. The brand is data, not code

Staff set the look at **`/admin/appearance`** (`appearance_settings`, migration 0067; `packages/api/src/modules/site/appearance.ts`; `apps/web/src/lib/appearance.ts`). It is drawn on the server in `modules/common/layout/base.tsx`.

| Setting | Values | Default | In CSS |
| --- | --- | --- | --- |
| Colour | `orange` `rose` `red` `yellow` `gray` `stone` `green` `blue` `violet` | orange | `html[data-theme]` → `--primary` and the rest (`packages/ui/shared/src/styles/themes`) |
| Font pair | `jakarta-kufi` `plex` `alexandria` `readex` `manrope-tajawal` `geist-plex` | jakarta-kufi | `--font-sans` (`FONT_STACKS`), word spacing (`FONT_WORD_SPACING`) |
| Corners | `none` `small` `medium` `large` `full` | medium | `--radius` |
| Default mode | `light` `dark` `system` | system | next-themes `defaultTheme` |
| Admin colour | a colour or none | none | `AdminColor` sets `html[data-theme]` in the admin |

**Never** hard-code a hex colour, a font family or a radius in a page. Use the tokens: `bg-primary`, `text-primary`, `text-muted-foreground`, `bg-card`, `border`, `rounded-lg` (follows `--radius`), `font-sans`. Status colours are fixed: success green, error red, partial amber, neutral grey, in soft tones, always with a word or icon beside them.

Each person picks light, dark or the device's mode with the sun/moon switch. Every page must be checked in **both** modes.

Every font pair has a Latin and an Arabic face: the product will be Arabic (C9). Plus Jakarta Sans draws a narrow word space, so it gets 0.08em (`FONT_WORD_SPACING`). A new pair needs a rendered comparison first (heading, body, prices, buttons, Arabic), never a guess.

## 2. Phone rules (each one fixed a real failure, or is the pattern the owner approved on 2026-11-29)

1. **Nothing may make the page wider than the screen.** A page that does is shrunk by the phone until it is unreadable. The shared fixes are in place: `SidebarInset` and `Card` carry `min-w-0`, the dashboard frame caps its children at `max-w-full`, and a `.grid` with no columns of its own gets `minmax(0, 1fr)` (`globals.css`). Do not undo them; never set a fixed width wider than about 340px on anything outside a scroll container.
2. **A grid's columns start at one on a phone**: `grid sm:grid-cols-3`, never a fixed `grid-cols-3` for content that holds text.
3. **Tables become cards on a phone.** The shared `DataTable` already does it: below `sm` each row is a card, its first column the title and the others label-and-value rows (the headers stay, so sorting still works). A hand-built table with more than about three columns gets its own phone card list (`sm:hidden` list, `hidden sm:block` table), as the keys list, the activity breakdowns and the pricing page's plan tabs do. Anything else wide sits in the shared `Table`'s own scroll container.
9. **One headline number per screen.** The figure the page is about (spend on Activity, available credit on Credits) is large (`text-4xl`); the others sit beside it in a two-column grid of small boxes (`grid grid-cols-2 gap-3 sm:grid-cols-3`). Prices are shown in their own boxes, never as a line of small print; the one exception is the public models list, which follows OpenRouter's card (prices in its meta line; owner, 2026-12-02).
4. **A card header with a button stacks on a phone**: `flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between`, and the button goes full width under the text.
5. **Tap targets are at least 40px high on a phone** (tabs, toggles, small buttons). The shared tabs are already 40px below `sm`.
6. **Long names wrap, they do not push**: `min-w-0` on the flex child and `[overflow-wrap:anywhere]` on ids and model names.
7. **Inputs are wide enough for their placeholder** (`min-w-28` in a table cell).
8. **Primary actions fill the width on a phone** (`w-full sm:w-auto`).

## 3. Structure and taste

- **Reference first.** Before a page, open the matching OpenRouter page on a phone and on desktop. Copy its structure and density, not its words. Then improve it: bigger numbers, fewer words, the action the user came for at the top.
- **Adapt, don't copy.** Regions are Saudi processing, not EU/US; payments are mada, Apple Pay, STC Pay and cards, never crypto; law is PDPL and ZATCA; no "community support" unless we run one.
- **One pattern per kind of screen.** Lists use the shared table or card list; settings pages use the settings card; numbers use the KPI tile. A second style for the same job is a reject.
- **Every async surface** has loading, empty and error states. An error never falls into an empty state.
- **Words**: short, plain, one idea per sentence. Body text is at least `text-sm` with `text-muted-foreground`; titles are `text-2xl font-semibold tracking-tight`; a kicker above a title is small, uppercase, `text-primary`, tracked.
- **Logos**: a provider without a logo shows its initial (`ProviderLogo name=…`), never an empty square.

## 4. Done-gate (run it, every time)

1. Lint, typecheck, and the web build. Restart the site only when the build **exit code** is 0 (`set -o pipefail`); a failed build once took staging down.
2. Run the audit on every page you touched, plus its neighbours:
   ```sh
   # pages.json: [{ "name": "keys", "url": "/dashboard/<org>/keys" }, { "name": "key", "url": "/dashboard/<org>/keys", "discover": "/keys/" }]
   node .agents/skills/lemru-design/scripts/audit.mjs <out> pages.json <session.json|->
   ```
   It opens each page on an iPhone-size screen (light and dark) and at 1280px, presses "Reject All" on the cookie banner, saves full-page screenshots, and reports per page: `overflowX` (the page is wider than the phone and shrinks), `offscreen`, `overlaps` between unrelated elements, `spills` (a child outside its button, badge or card), `clipped` text and `tiny` tap targets. Adjacent sidebar items and the sidebar's "Toggle" rail show up as false positives.
   - A session file comes from `saveSession` in a scratch script with the test accounts in `/root/.lemru/`; delete it afterwards.
   - Also run it with the owner's settings when they differ from the defaults: set them in `/admin/appearance`, audit, set them back.
3. **Look** at the phone screenshots yourself (a sheet of four or five side by side), in light and dark. A green report is not a good page.
4. Send the owner the phone screenshots of what changed, without real people's emails in them.
