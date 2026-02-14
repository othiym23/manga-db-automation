// Discover New Volumes from Series Pages
// Airtable Automation Script — "Run a script" action
//
// Trigger: Scheduled (every 15 minutes) or button-click
// Input variables: none required (reads from series table directly)
//
// Processes a batch of series that haven't been checked recently,
// fetches their publisher series pages, and creates records for
// any new volumes discovered.

const BATCH_SIZE = 5; // series per run — keep well within 30s timeout

const seriesTable = base.getTable('series');
const volumeTable = base.getTable('漫画の巻');

// Load series records, sorted by last checked (oldest first)
const seriesRecords = (await seriesTable.selectRecordsAsync({
    fields: ['原題', 'Japanese publisher', 'series page', 'last checked', 'known volume codes'],
    sorts: [{ field: 'last checked', direction: 'asc' }]
})).records;

// Filter to series that have a series page URL
const eligibleSeries = seriesRecords.filter(r => r.getCellValueAsString('series page'));

// Take the batch
const batch = eligibleSeries.slice(0, BATCH_SIZE);

if (batch.length === 0) {
    console.log('No series to check.');
    return;
}

console.log(`Checking ${batch.length} series...`);

for (const series of batch) {
    const title = series.getCellValueAsString('原題');
    const seriesPageUrl = series.getCellValueAsString('series page');
    const knownCodesStr = series.getCellValueAsString('known volume codes');
    const knownCodes = new Set(knownCodesStr ? knownCodesStr.split(',').map(c => c.trim()) : []);

    // Get publisher name from linked record
    const publisherValue = series.getCellValue('Japanese publisher');
    // Linked record field returns an array of { id, name } objects
    const publisherName = Array.isArray(publisherValue) && publisherValue.length > 0
        ? publisherValue[0].name
        : '';

    console.log(`\n--- ${title} (${publisherName}) ---`);

    let volumes;
    try {
        if (seriesPageUrl.includes('kadokawa.co.jp')) {
            volumes = await fetchKadokawaVolumes(seriesPageUrl);
        } else if (seriesPageUrl.includes('kodansha.co.jp') || seriesPageUrl.includes('kc.kodansha.co.jp')) {
            volumes = await fetchKodanshaVolumes(seriesPageUrl);
        } else if (seriesPageUrl.includes('houbunsha.co.jp')) {
            volumes = await fetchHoubunshhaVolumes(seriesPageUrl);
        } else {
            console.log(`  Unsupported publisher URL: ${seriesPageUrl}`);
            continue;
        }
    } catch (err) {
        console.error(`  Error fetching volumes for ${title}: ${err.message}`);
        continue;
    }

    if (!volumes || volumes.length === 0) {
        console.log('  No volumes found.');
        await updateSeriesTimestamp(series, knownCodes);
        continue;
    }

    // Find new volumes
    const newVolumes = volumes.filter(v => !knownCodes.has(v.code));

    if (newVolumes.length === 0) {
        console.log(`  All ${volumes.length} volumes already known.`);
        await updateSeriesTimestamp(series, knownCodes);
        continue;
    }

    console.log(`  Found ${newVolumes.length} new volume(s) out of ${volumes.length} total.`);

    // Create records for new volumes (batch of up to 50)
    const recordsToCreate = newVolumes.map(v => {
        const fields = {
            'タイトル': v.title,
            'status': { name: 'want' },
        };
        if (v.releaseDate) fields['release date'] = v.releaseDate;
        if (v.coverUrl) fields['cover'] = [{ url: v.coverUrl }];
        if (v.publisherPageUrl) fields['publisher page'] = v.publisherPageUrl;
        if (v.isbn) {
            fields['Amazon page'] = `https://www.amazon.co.jp/s?k=${v.isbn}&i=stripbooks`;
        }
        // If you have creator name available:
        // if (v.creator) fields['漫画家の音読み'] = v.creator;
        return { fields };
    });

    // Create in batches of 50
    for (let i = 0; i < recordsToCreate.length; i += 50) {
        const chunk = recordsToCreate.slice(i, i + 50);
        await volumeTable.createRecordsAsync(chunk);
    }

    // Update known codes
    for (const v of newVolumes) {
        knownCodes.add(v.code);
    }

    console.log(`  Created ${newVolumes.length} new volume record(s).`);
    await updateSeriesTimestamp(series, knownCodes);
}

console.log('\nDone.');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function updateSeriesTimestamp(seriesRecord, knownCodes) {
    await seriesTable.updateRecordAsync(seriesRecord.id, {
        'last checked': new Date().toISOString().split('T')[0],
        'known volume codes': [...knownCodes].join(','),
    });
}

// ---------------------------------------------------------------------------
// Kadokawa: GET /series/{id}/ with XMLHttpRequest header → JSON
// ---------------------------------------------------------------------------

async function fetchKadokawaVolumes(seriesPageUrl) {
    // Extract series ID from URL: /series/{id}/
    const idMatch = seriesPageUrl.match(/\/series\/(\d+)/);
    if (!idMatch) {
        console.log('  Could not extract Kadokawa series ID');
        return [];
    }
    const seriesId = idMatch[1];

    const resp = await fetch(`https://www.kadokawa.co.jp/series/${seriesId}/`, {
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });

    if (!resp.ok) {
        console.error(`  Kadokawa series API returned ${resp.status}`);
        return [];
    }

    const data = await resp.json();
    if (!data.seriesList || !Array.isArray(data.seriesList)) {
        console.log('  No seriesList in Kadokawa response');
        return [];
    }

    return data.seriesList.map(item => ({
        code: item.itemCode,
        title: item.title,
        isbn: item.isbn,
        releaseDate: formatDate(item.release_date),
        coverUrl: item.bookCoverUrl,
        publisherPageUrl: `https://www.kadokawa.co.jp/product/${item.itemCode}/`,
        creator: item.person,
        imprint: item.subgenreName,
    }));
}

// ---------------------------------------------------------------------------
// Kodansha: GET /titles/{id}/api?count=0 → JSON
// ---------------------------------------------------------------------------

async function fetchKodanshaVolumes(seriesPageUrl) {
    // Extract title ID from URL: /titles/{id} or /titles/{id}#publications
    const idMatch = seriesPageUrl.match(/\/titles\/(\d+)/);
    if (!idMatch) {
        console.log('  Could not extract Kodansha title ID');
        return [];
    }
    const titleId = idMatch[1];

    const resp = await fetch(`https://www.kodansha.co.jp/titles/${titleId}/api?count=0`);

    if (!resp.ok) {
        console.error(`  Kodansha titles API returned ${resp.status}`);
        return [];
    }

    const data = await resp.json();
    if (!data.products || !Array.isArray(data.products)) {
        console.log('  No products in Kodansha response');
        return [];
    }

    return data.products.map(item => ({
        code: item.product_code,
        title: item.name,
        isbn: null, // Kodansha API doesn't return ISBN — enrichment script handles it
        releaseDate: formatDate(item.oldest_release_on),
        coverUrl: item.imageUrl,
        publisherPageUrl: `https://www.kodansha.co.jp/comic/products/${item.product_code}`,
        imprint: item.label,
    }));
}

// ---------------------------------------------------------------------------
// Houbunsha: fetch series page HTML, parse volume listings
// ---------------------------------------------------------------------------

async function fetchHoubunshhaVolumes(seriesPageUrl) {
    const resp = await fetch(seriesPageUrl);
    if (!resp.ok) {
        console.error(`  Houbunsha fetch returned ${resp.status}`);
        return [];
    }
    const html = await resp.text();

    const volumes = [];

    // Houbunsha series pages list volumes with links to detail pages.
    // Look for volume entries — typically links to detail.php with ISBN or
    // image references containing ISBNs.
    // Pattern: find all ISBN-13s on the page and associated data
    const isbnPattern = /978\d{10}/g;
    const foundIsbns = new Set();
    let match;
    while ((match = isbnPattern.exec(html)) !== null) {
        foundIsbns.add(match[0]);
    }

    // For each unique ISBN, try to extract surrounding context
    for (const isbn of foundIsbns) {
        const vol = {
            code: isbn,
            isbn: isbn,
            coverUrl: `https://houbunsha.co.jp/items/comic/w214/${isbn}.jpg`,
            publisherPageUrl: `https://houbunsha.co.jp/comics/detail.php?p=${isbn}`,
            title: null,
            releaseDate: null,
        };

        // Try to find title near this ISBN in the HTML
        // Look for text preceding the ISBN within a reasonable window
        const isbnPos = html.indexOf(isbn);
        if (isbnPos > 0) {
            const context = html.substring(Math.max(0, isbnPos - 500), isbnPos + 200);

            // Try to find a title-like string (text inside an <a> or heading tag near the ISBN)
            const titleMatch = context.match(/<a[^>]*>([^<]{2,60})<\/a>/);
            if (titleMatch) {
                vol.title = titleMatch[1].trim();
            }

            // Look for date near this ISBN
            const dateMatch = context.match(/(\d{4})[\/\.\-年](\d{1,2})[\/\.\-月](\d{1,2})/);
            if (dateMatch) {
                vol.releaseDate = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
            }
        }

        volumes.push(vol);
    }

    return volumes;
}

// ---------------------------------------------------------------------------
// Date formatting helper
// ---------------------------------------------------------------------------

function formatDate(dateStr) {
    if (!dateStr) return null;

    // Handle YYYY-MM-DD or YYYY/MM/DD
    const isoMatch = dateStr.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (isoMatch) {
        return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    }

    // Handle Japanese format: YYYY年MM月DD日
    const jpMatch = dateStr.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    if (jpMatch) {
        return `${jpMatch[1]}-${jpMatch[2].padStart(2, '0')}-${jpMatch[3].padStart(2, '0')}`;
    }

    return dateStr;
}
