// Enrich Volume from Publisher URL
// Airtable Automation Script — "Run a script" action
//
// Trigger: When a record in 漫画の巻 is updated (field: publisher page)
// Input variables (configure in Airtable UI):
//   recordId  — the record ID from the trigger
//   url       — the value of the "publisher page" field from the trigger

const config = input.config();
const { recordId, url } = config;

if (!url) {
    console.log('No publisher page URL provided, skipping.');
    return;
}

const table = base.getTable('漫画の巻');

// Check which fields are already filled so we only populate empty ones
const record = (await table.selectRecordsAsync({ fields: ['タイトル', 'cover', 'release date', 'インプリント', 'Amazon page'] }))
    .records.find(r => r.id === recordId);

if (!record) {
    console.error(`Record ${recordId} not found`);
    return;
}

const existingTitle = record.getCellValueAsString('タイトル');
const existingCover = record.getCellValue('cover');
const existingDate = record.getCellValueAsString('release date');
const existingImprint = record.getCellValueAsString('インプリント');
const existingAmazon = record.getCellValueAsString('Amazon page');

// Detect publisher from URL
let metadata;
if (url.includes('kadokawa.co.jp')) {
    metadata = await parseKadokawa(url);
} else if (url.includes('kodansha.co.jp') || url.includes('kc.kodansha.co.jp')) {
    metadata = await parseKodansha(url);
} else if (url.includes('houbunsha.co.jp')) {
    metadata = await parseHoubunsha(url);
} else {
    console.log(`Unsupported publisher URL: ${url}`);
    return;
}

if (!metadata) {
    console.log('Failed to parse metadata from URL');
    return;
}

console.log('Parsed metadata:', JSON.stringify(metadata, null, 2));

// Build update object — only fill empty fields
const updates = {};

if (!existingTitle && metadata.title) {
    updates['タイトル'] = metadata.title;
}
if (!existingCover && metadata.coverUrl) {
    updates['cover'] = [{ url: metadata.coverUrl }];
}
if (!existingDate && metadata.releaseDate) {
    updates['release date'] = metadata.releaseDate;
}
if (!existingImprint && metadata.imprint) {
    // インプリント is a linked record field — if your setup uses a simple string,
    // change this. For linked records, you'd need to look up the record ID.
    // For now, skip if it's a linked record and handle manually, or use a
    // single-line text field for simplicity.
}
if (!existingAmazon && metadata.isbn) {
    updates['Amazon page'] = `https://www.amazon.co.jp/s?k=${metadata.isbn}&i=stripbooks`;
}

if (Object.keys(updates).length === 0) {
    console.log('All fields already populated, nothing to update.');
    return;
}

await table.updateRecordAsync(recordId, updates);
console.log('Updated record with:', Object.keys(updates).join(', '));

// ---------------------------------------------------------------------------
// Publisher parsers
// ---------------------------------------------------------------------------

async function parseKadokawa(pageUrl) {
    // Extract product code from URL: /product/{code}/
    const codeMatch = pageUrl.match(/\/product\/([^\/]+)/);
    if (!codeMatch) {
        console.log('Could not extract Kadokawa product code from URL');
        return null;
    }
    const code = codeMatch[1];

    const resp = await fetch(pageUrl);
    if (!resp.ok) {
        console.error(`Kadokawa fetch failed: ${resp.status}`);
        return null;
    }
    const html = await resp.text();

    // Extract from dataLayer JS object
    const result = {};

    // Title from dataLayer or <title> tag
    const dlTitleMatch = html.match(/['"]title['"]\s*:\s*['"]([^'"]+)['"]/);
    if (dlTitleMatch) {
        result.title = dlTitleMatch[1];
    } else {
        const titleMatch = html.match(/<title>([^<]+)<\/title>/);
        if (titleMatch) {
            result.title = titleMatch[1].replace(/\s*[|｜].*$/, '').trim();
        }
    }

    // ISBN from page body — look for 13-digit ISBN pattern
    const isbnMatch = html.match(/ISBN[：:\s]*(\d{13})/i) || html.match(/(\d{13})/);
    if (isbnMatch) {
        result.isbn = isbnMatch[1];
    }

    // Release date — Japanese format: YYYY年MM月DD日 or YYYY/MM/DD
    const dateMatch = html.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/)
        || html.match(/発売日[：:\s]*(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (dateMatch) {
        result.releaseDate = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
    }

    // Cover URL from CDN
    // Pattern: https://cdn.kdkw.jp/cover_1000/{prefix}/{code}.webp
    // The prefix is typically the first few chars of the code
    const coverMatch = html.match(/(https:\/\/cdn\.kdkw\.jp\/cover_\d+\/[^"'\s]+)/);
    if (coverMatch) {
        result.coverUrl = coverMatch[1];
    } else {
        // Try og:image
        const ogMatch = html.match(/property="og:image"\s+content="([^"]+)"/);
        if (ogMatch) {
            result.coverUrl = ogMatch[1];
        }
    }

    // Imprint/label
    const imprintMatch = html.match(/レーベル[：:\s]*([^<\n]+)/);
    if (imprintMatch) {
        result.imprint = imprintMatch[1].trim();
    }

    return result;
}

async function parseKodansha(pageUrl) {
    // Normalize URL — kc.kodansha.co.jp redirects to kodansha.co.jp
    let normalizedUrl = pageUrl.replace('kc.kodansha.co.jp', 'www.kodansha.co.jp');

    // Extract product code from URL: /comic/products/{code} or /products/{code}
    const codeMatch = normalizedUrl.match(/\/products?\/(\d+)/);
    if (!codeMatch) {
        console.log('Could not extract Kodansha product code from URL');
        return null;
    }

    const resp = await fetch(normalizedUrl);
    if (!resp.ok) {
        console.error(`Kodansha fetch failed: ${resp.status}`);
        return null;
    }
    const html = await resp.text();

    const result = {};

    // Title from <title> or og:title
    const ogTitleMatch = html.match(/property="og:title"\s+content="([^"]+)"/);
    if (ogTitleMatch) {
        result.title = ogTitleMatch[1];
    } else {
        const titleMatch = html.match(/<title>([^<]+)<\/title>/);
        if (titleMatch) {
            result.title = titleMatch[1].replace(/\s*[|｜].*$/, '').trim();
        }
    }

    // ISBN from page body
    const isbnMatch = html.match(/ISBN[：:\s]*(\d{13})/i) || html.match(/978\d{10}/);
    if (isbnMatch) {
        result.isbn = typeof isbnMatch[1] === 'string' ? isbnMatch[1] : isbnMatch[0];
    }

    // Release date
    const dateMatch = html.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/)
        || html.match(/発売日[：:\s]*(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (dateMatch) {
        result.releaseDate = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
    }

    // Cover image from og:image or page content
    const ogImgMatch = html.match(/property="og:image"\s+content="([^"]+)"/);
    if (ogImgMatch) {
        result.coverUrl = ogImgMatch[1];
    } else {
        const coverMatch = html.match(/(https:\/\/dvs-cover\.kodansha\.co\.jp\/[^"'\s]+)/);
        if (coverMatch) {
            result.coverUrl = coverMatch[1];
        }
    }

    // Imprint/label
    const imprintMatch = html.match(/レーベル[：:\s]*([^<\n]+)/)
        || html.match(/"label"\s*:\s*"([^"]+)"/);
    if (imprintMatch) {
        result.imprint = imprintMatch[1].trim();
    }

    return result;
}

async function parseHoubunsha(pageUrl) {
    // Houbunsha uses Shift_JIS encoding. Airtable's fetch returns the raw bytes
    // as text, which may garble Japanese characters. We'll try to work with what
    // we can extract (ISBNs, dates, image URLs are ASCII-safe).
    const resp = await fetch(pageUrl);
    if (!resp.ok) {
        console.error(`Houbunsha fetch failed: ${resp.status}`);
        return null;
    }

    // Try to get the response as text — Japanese may be garbled but
    // ISBN, dates, and image URLs should survive
    const html = await resp.text();

    const result = {};

    // Title — try og:title first (may be UTF-8 in meta tag)
    const ogTitleMatch = html.match(/property="og:title"\s+content="([^"]+)"/);
    if (ogTitleMatch) {
        result.title = ogTitleMatch[1];
    } else {
        const titleMatch = html.match(/<title>([^<]+)<\/title>/);
        if (titleMatch) {
            result.title = titleMatch[1].replace(/\s*[|｜].*$/, '').trim();
        }
    }

    // ISBN from page body — 13-digit pattern
    const isbnMatch = html.match(/(\d{13})/);
    if (isbnMatch) {
        result.isbn = isbnMatch[1];
    }

    // Release date
    const dateMatch = html.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/)
        || html.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (dateMatch) {
        result.releaseDate = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
    }

    // Cover image — pattern: /items/comic/w214/{isbn}.jpg
    if (result.isbn) {
        result.coverUrl = `https://houbunsha.co.jp/items/comic/w214/${result.isbn}.jpg`;
    } else {
        // Try to find any cover image URL in the page
        const imgMatch = html.match(/(\/items\/comic\/w214\/[^"'\s]+\.jpg)/);
        if (imgMatch) {
            result.coverUrl = `https://houbunsha.co.jp${imgMatch[1]}`;
            // Extract ISBN from the image filename
            const imgIsbn = imgMatch[1].match(/(\d{13})/);
            if (imgIsbn) {
                result.isbn = imgIsbn[1];
            }
        }
    }

    return result;
}
