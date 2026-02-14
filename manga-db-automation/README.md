# Airtable Automation Scripts

Two scripts for automating manga volume data entry in the `漫画の巻` Airtable base.

## Prerequisites

### New fields on `漫画の巻` table

| Field name       | Type             | Notes                                         |
| ---------------- | ---------------- | --------------------------------------------- |
| `publisher page` | URL              | Publisher's product page for this volume       |
| `Amazon page`    | URL              | Auto-generated Amazon search URL from ISBN    |

These may already exist — confirm the field names match exactly.

### New field on `series` table

| Field name           | Type              | Notes                                               |
| -------------------- | ----------------- | --------------------------------------------------- |
| `known volume codes` | Long text         | Comma-separated product codes tracked by the script  |
| `last checked`       | Date              | Timestamp of last discovery run                      |

The `series` table should already have:

| Field name           | Type              | Notes                                              |
| -------------------- | ----------------- | -------------------------------------------------- |
| `原題`               | Single line text  | Series title                                       |
| `Japanese publisher` | Link to publishers| Publisher record (lookup key: `会社名`)             |
| `series page`        | URL               | Publisher's series listing page                     |

---

## Automation 1: Enrich Volume (`enrich-volume.js`)

Fetches a publisher product page and fills in metadata on the volume record.

### Setup

1. **Create automation** in Airtable
2. **Trigger**: "When a record is updated" on `漫画の巻` table
   - Watch field: `publisher page`
   - Condition (optional): `cover` is empty (so it doesn't re-run on already-enriched records)
3. **Action**: "Run a script"
4. **Paste** the contents of `enrich-volume.js` into the script editor
5. **Configure input variables** (click "Add input variable" in the left panel):

| Variable name | Source                                    |
| ------------- | ----------------------------------------- |
| `recordId`    | Trigger → Record ID                       |
| `url`         | Trigger → `publisher page` field value    |

### What it populates

| Field          | Source                                    |
| -------------- | ----------------------------------------- |
| `タイトル`     | Parsed from page title / og:title         |
| `cover`        | Cover image URL (Airtable downloads it)   |
| `release date` | Parsed from page body                     |
| `Amazon page`  | Constructed: `amazon.co.jp/s?k={ISBN13}`  |

### Supported publishers

| Publisher  | URL pattern                                | Data source                  |
| ---------- | ------------------------------------------ | ---------------------------- |
| Kadokawa   | `kadokawa.co.jp/product/{code}/`           | HTML (dataLayer + body)      |
| Kodansha   | `kodansha.co.jp/comic/products/{code}`     | HTML (meta tags + body)      |
| Houbunsha  | `houbunsha.co.jp/comics/detail.php?p=...`  | HTML (Shift_JIS, ASCII-safe) |

---

## Automation 2: Discover Volumes (`discover-volumes.js`)

Checks series pages for new volumes and creates records automatically.

### Setup

1. **Create automation** in Airtable
2. **Trigger**: "At a scheduled time" — every 15 minutes
   - Alternative: button-click trigger on the `series` table
3. **Action**: "Run a script"
4. **Paste** the contents of `discover-volumes.js` into the script editor
5. **No input variables needed** — the script reads directly from the `series` table

### How it works

1. Loads all series records sorted by `last checked` (oldest first)
2. Takes a batch of 5 series per run
3. For each series, fetches the publisher's series/title page:
   - **Kadokawa**: `GET /series/{id}/` with `X-Requested-With: XMLHttpRequest` header → JSON response with `seriesList[]`
   - **Kodansha**: `GET /titles/{id}/api?count=0` → JSON response with `products[]`
   - **Houbunsha**: Fetches HTML, extracts ISBN-13 patterns from page
4. Compares discovered volume codes against `known volume codes`
5. Creates new records in `漫画の巻` with status `want` and all available metadata
6. Updates `last checked` and `known volume codes` on the series record

### Batching

- 5 series per run (configurable via `BATCH_SIZE` constant)
- Each fetch takes ~2-3 seconds, keeping total well under 30-second timeout
- At 15-minute intervals, all 150 series are checked within ~7.5 hours

### New volume records are created with

| Field          | Value                                                      |
| -------------- | ---------------------------------------------------------- |
| `タイトル`     | Volume title from API/HTML                                 |
| `status`       | `want`                                                     |
| `release date` | From API/HTML (if available)                               |
| `cover`        | Cover image URL from API/HTML                              |
| `publisher page` | Constructed product page URL                             |
| `Amazon page`  | From ISBN (Kadokawa/Houbunsha only — Kodansha API lacks ISBN) |

For Kodansha volumes missing ISBN: paste the `publisher page` URL and let the enrichment automation fill in the Amazon link.

---

## Verification

1. **Test enrichment**: Create a volume record with only a `publisher page` URL filled in (one per publisher). Manually run the enrichment automation and verify all fields populate.

   Test URLs:
   - Kadokawa: any `https://www.kadokawa.co.jp/product/{code}/` URL
   - Kodansha: any `https://www.kodansha.co.jp/comic/products/{code}` URL
   - Houbunsha: any `https://houbunsha.co.jp/comics/detail.php?p=...` URL

2. **Test discovery**: Create a series record with a `series page` URL and empty `known volume codes`. Run the discovery automation and verify it creates volume records.

3. **Verify images**: Confirm Airtable downloads and re-hosts the cover images from the provided URLs.

4. **Verify Amazon URLs**: Click a generated Amazon link and confirm it resolves to a search results page on amazon.co.jp showing the correct volume.

---

## Troubleshooting

- **Script timeout**: Reduce `BATCH_SIZE` in `discover-volumes.js`
- **Garbled Houbunsha titles**: Houbunsha uses Shift_JIS encoding. ISBN, dates, and image URLs parse correctly, but Japanese text in titles may be garbled. The enrichment script can be used as a follow-up to fix titles.
- **Missing cover images**: Some publishers serve covers from CDNs that may block non-browser requests. Check the Airtable automation log for the image URL and test it in a browser.
- **Kodansha missing ISBN/Amazon**: The Kodansha titles API doesn't return ISBNs. After discovery creates the record, paste the publisher page URL to trigger enrichment, which extracts ISBN from the product page HTML.
