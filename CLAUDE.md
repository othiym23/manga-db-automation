# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Offline-first PWA for tracking a Japanese manga collection (~150 active series). Designed for use while shopping in bookstores. The backend is an Airtable base; the frontend is a single monolithic HTML file with no build system or dependencies.

## Architecture

**Single-file SPA** (`manga-tracker.html`): All CSS, HTML, and JavaScript in one file. No framework, no npm, no build step. Served as a static file via GitHub Pages.

**Data flow**: Airtable REST API → IndexedDB cache → DOM rendering. Status changes write to IndexedDB immediately and queue for Airtable sync when online.

**Key sections within `manga-tracker.html`** (by line region):
- CSS variables and styles: lines 14–510
- HTML structure (header, filters, volume list, modal): lines 512–568
- CONFIG and state: lines 572–586
- IndexedDB operations (open, save, load, sync queue): lines 588–664
- Airtable API (fetch all, update record): lines 666–703
- Sync orchestration: lines 705–763
- UI updates and filtering/sorting: lines 765–826
- Rendering (volume list, modal): lines 828–966
- Status change flow: lines 968–1031
- Event listeners and init: lines 1033–1073

**Airtable schema** (table: `漫画の巻`):
- `タイトル` — volume title (string)
- `漫画家の音読み` — creator name reading (string array, used for search/sort)
- `release date` — release date (date string)
- `imprint publisher` — publisher name (string array)
- `インプリント` — imprint name (string array)
- `status` — one of: `want`, `pending`, `queued`, `purchased`, `shelved`
- `cover` — cover art (Airtable attachment with thumbnails)
- `imprint logotype` — imprint logo (Airtable attachment)
- `publisher page` — URL to the publisher's product page for this volume
- `Amazon page` — URL to Amazon.co.jp search for this volume (auto-generated from ISBN)

**Airtable schema** (table: `series`):
- `原題` — series title (string)
- `Japanese publisher` — linked record to publishers table (lookup key: `会社名`)
- `series page` — URL to the publisher's series listing page
- `last checked` — date of last discovery automation run
- `known volume codes` — comma-separated product codes tracked by the discovery script

**PWA manifest** (`manifest.json`): `start_url` is `/manga-tracker-pwa/manga-tracker.html` (matches GitHub Pages repo path). No service worker is implemented yet despite README mentioning one.

## Airtable Automations (`airtable-scripts/`)

Scripts designed to be pasted into Airtable's "Run a script" automation action. Not executed from this repo — they run server-side in Airtable's sandboxed JS environment (no DOM, no npm, 30-second timeout, max 50 fetch requests per run).

**`enrich-volume.js`**: Triggered when `publisher page` is set on a `漫画の巻` record. Fetches the URL, parses metadata (title, cover, release date, ISBN), and fills in empty fields. Detects publisher from URL domain.

**`discover-volumes.js`**: Scheduled every 15 minutes. Processes 5 series per run (oldest `last checked` first), fetches volume listings from publisher APIs, and creates new `漫画の巻` records with status `want`.

**Publisher API details**:
- **Kadokawa**: Series API at `GET /series/{id}/` with `X-Requested-With: XMLHttpRequest` header returns JSON with `seriesList[]`. Product pages at `/product/{code}/` have a `dataLayer` JS object with metadata. Cover CDN: `cdn.kdkw.jp/cover_1000/`.
- **Kodansha**: Titles API at `GET /titles/{id}/api?count=0` returns JSON with `products[]`. API does **not** return ISBNs — must fetch individual product pages at `/comic/products/{code}` to extract ISBN from HTML. Cover CDN: `dvs-cover.kodansha.co.jp`.
- **Houbunsha**: Static HTML pages in Shift_JIS encoding. No API. ISBNs extracted via regex from page body. Cover images at `houbunsha.co.jp/items/comic/w214/{isbn}.jpg`.

## Development

No build, lint, or test commands. Open `manga-tracker.html` directly in a browser. The Airtable API token is embedded in the HTML (line 575) — do not commit token changes to public repos.

## Known Issues

- **Sorting bug** on line 818: `impA.localeCompare(impA)` should be `impA.localeCompare(impB)`
- No pagination — `fetchFromAirtable()` only gets the first page of Airtable results (max 100 records). Airtable pagination via `offset` is not implemented.
- Sync queue is cleared in bulk after processing — if one update fails, all queued updates are still cleared.
- UI uses `innerHTML` with unsanitized Airtable field values.

## Conventions

- UI text is in Japanese throughout. Field names in the Airtable schema mix Japanese and English.
- Dark theme with gold accent (#d4af37). Status colors: purple=want, pink=pending, blue=queued, green=purchased, yellow=shelved.
- Volumes are grouped by publisher → imprint → creator in the list view.
- The app is mobile-first and optimized for portrait orientation on iPhone.
