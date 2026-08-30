const { getDb } = require('../db');
const { floorToDailyBucket, inGpuWindow } = require('../services/bucket');
const { waitForModel } = require('../services/ollama');
const settings = require('../services/settings');
const { ingestAllFeeds } = require('./ingest');
const { dedupArticles } = require('./dedup');
const { summarizeAll, looksLikeMetaSummary } = require('./summarize');

const GPU_WAIT_MS = 20 * 60 * 1000;
const GPU_OFF_WAIT_MS = 15 * 1000;
const EDITION_WINDOW_MS = 24 * 60 * 60 * 1000;

// In-process lock to prevent concurrent runs
let running = false;
function isRunning() { return running; }

/**
 * Execute one pipeline tick: ingest -> dedup -> summarize -> persist.
 * Idempotent: checks if an edition for the current daily 18:00 bucket already exists.
 */
async function runTick() {
  if (running) {
    console.log('[Run] Pipeline already running, skipping.');
    return { skipped: true, reason: 'already_running' };
  }

  running = true;
  try {
    const db = getDb();
    const s = settings.get();
    const now = new Date();
    const bucket = floorToDailyBucket(now, s.timezone);
    console.log(`[Run] Starting tick for bucket: ${bucket} (tz=${s.timezone})`);

    // Check if edition already exists for this bucket
    const existing = db.prepare('SELECT id FROM editions WHERE bucket = ?').get(bucket);
    if (existing) {
      console.log(`[Run] Edition for bucket ${bucket} already exists (id=${existing.id}), skipping.`);
      return { skipped: true, reason: 'already_exists', editionId: existing.id };
    }

    const waitMs = inGpuWindow(now, s.timezone) ? GPU_WAIT_MS : GPU_OFF_WAIT_MS;
    const modelReady = await waitForModel(waitMs);
    if (!modelReady) {
      console.warn(`[Run] LLM not ready after ${Math.round(waitMs / 1000)}s; summaries may fall back.`);
    }

    // Step 1: Ingest
    console.log('[Run] Step 1: Ingest');
    const rawArticles = await ingestAllFeeds();
    if (rawArticles.length === 0) {
      console.log('[Run] No articles ingested, creating empty edition.');
      const info = db.prepare('INSERT INTO editions (bucket, title) VALUES (?, ?)').run(
        bucket,
        formatEditionTitle(bucket, s.timezone)
      );
      return { editionId: info.lastInsertRowid, articleCount: 0 };
    }

    // Step 2: Filter articles to align with the edition's time window.
    // Everything is stored in UTC. The bucket is the UTC instant of the
    // daily 18:00 tick in the configured timezone. We keep only articles whose
    // pub_date falls within the 24h window ENDING at the bucket:
    //   - pub_date >= bucket - 24h (not too old — belongs to an earlier edition)
    //   - pub_date <= bucket       (strict — an article published after the
    //                              bucket goes to the NEXT edition)
    // Example: an article published at 13:00 Paris goes to that day's 18h
    // edition, not the previous day's.
    console.log('[Run] Step 2: Filter by bucket window [bucket-24h, bucket]');
    const bucketMs = new Date(bucket).getTime();
    const windowedArticles = rawArticles.filter((a) => {
      const t = Date.parse(a.pubDate);
      if (Number.isNaN(t)) return true; // keep if unparseable
      return t >= bucketMs - EDITION_WINDOW_MS && t <= bucketMs;
    });
    const outOfWindow = rawArticles.length - windowedArticles.length;
    if (outOfWindow > 0) {
      const tooOld = rawArticles.filter((a) => {
        const t = Date.parse(a.pubDate);
        return !Number.isNaN(t) && t < bucketMs - EDITION_WINDOW_MS;
      }).length;
      const afterBucket = rawArticles.filter((a) => {
        const t = Date.parse(a.pubDate);
        return !Number.isNaN(t) && t > bucketMs;
      }).length;
      console.log(`[Run] Filtered ${outOfWindow} articles out of window (${tooOld} too old, ${afterBucket} after bucket)`);
    }
    if (windowedArticles.length === 0) {
      console.log('[Run] No articles in window, creating empty edition.');
      const info = db.prepare('INSERT INTO editions (bucket, title) VALUES (?, ?)').run(
        bucket,
        formatEditionTitle(bucket, s.timezone)
      );
      return { editionId: info.lastInsertRowid, articleCount: 0 };
    }

    // Step 3: Dedup
    console.log('[Run] Step 3: Dedup');
    const deduped = await dedupArticles(windowedArticles);
    if (deduped.length === 0) {
      console.log('[Run] No articles after dedup, creating empty edition.');
      const info = db.prepare('INSERT INTO editions (bucket, title) VALUES (?, ?)').run(
        bucket,
        formatEditionTitle(bucket, s.timezone)
      );
      return { editionId: info.lastInsertRowid, articleCount: 0 };
    }

    // Step 4: Summarize
    console.log('[Run] Step 4: Summarize');
    const summarized = await summarizeAll(deduped);

    // Step 5: Persist
    console.log('[Run] Step 5: Persist');
    const editionTitle = formatEditionTitle(bucket, s.timezone);

    const transaction = db.transaction(() => {
      const editionInfo = db.prepare('INSERT INTO editions (bucket, title) VALUES (?, ?)').run(bucket, editionTitle);
      const editionId = editionInfo.lastInsertRowid;

      const insertArticle = db.prepare(`
        INSERT INTO articles (edition_id, url_hash, title, description, link, image_url, source, pub_date, summary, summary_fallback, position)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (let i = 0; i < summarized.length; i++) {
        const a = summarized[i];
        insertArticle.run(
          editionId,
          a.url_hash,
          a.title,
          a.description,
          a.link,
          a.image_url,
          a.source,
          a.pubDate,
          a.summary,
          a.summary_fallback,
          i
        );
      }

      return editionId;
    });

    const editionId = transaction();
    console.log(`[Run] Done. Edition ${editionId} created with ${summarized.length} articles.`);

    return { editionId, articleCount: summarized.length };
  } catch (err) {
    console.error('[Run] Pipeline error:', err);
    throw err;
  } finally {
    running = false;
  }
}

/**
 * Re-run Ollama summaries for articles that fell back to the raw description.
 * Does not re-ingest or re-dedup. editionId omitted = latest edition.
 */
async function resummarizeEdition(editionId) {
  if (running) {
    console.log('[Resummarize] Pipeline already running, skipping.');
    return { skipped: true, reason: 'already_running' };
  }

  running = true;
  try {
    const db = getDb();
    let id = null;
    if (editionId != null && editionId !== '') {
      id = Number(editionId);
      if (!Number.isInteger(id) || id < 1) {
        return { skipped: true, reason: 'invalid_edition' };
      }
    }
    if (!id) {
      const latest = db.prepare('SELECT id FROM editions ORDER BY bucket DESC LIMIT 1').get();
      if (!latest) return { skipped: true, reason: 'no_edition' };
      id = latest.id;
    }

    const rows = db.prepare(
      'SELECT id, title, description, summary, summary_fallback FROM articles WHERE edition_id = ?'
    ).all(id).filter((r) => r.summary_fallback === 1 || looksLikeMetaSummary(r.summary));

    if (rows.length === 0) {
      console.log(`[Resummarize] Edition ${id}: nothing to do.`);
      return { editionId: id, attempted: 0, updated: 0, remainingFallback: 0 };
    }

    console.log(`[Resummarize] Edition ${id}: ${rows.length} fallback articles`);
    const summarized = await summarizeAll(
      rows.map((r) => ({ id: r.id, title: r.title, description: r.description || '' }))
    );

    const update = db.prepare('UPDATE articles SET summary = ?, summary_fallback = ? WHERE id = ?');
    const persist = db.transaction(() => {
      let updated = 0;
      for (const a of summarized) {
        update.run(a.summary, a.summary_fallback, a.id);
        if (!a.summary_fallback) updated += 1;
      }
      return updated;
    });
    const updated = persist();
    const remaining = db.prepare(
      'SELECT id, summary, summary_fallback FROM articles WHERE edition_id = ?'
    ).all(id).filter((r) => r.summary_fallback === 1 || looksLikeMetaSummary(r.summary)).length;

    console.log(`[Resummarize] Done. ${updated} French summaries, ${remaining} still fallback.`);
    return { editionId: id, attempted: rows.length, updated, remainingFallback: remaining };
  } catch (err) {
    console.error('[Resummarize] error:', err);
    throw err;
  } finally {
    running = false;
  }
}

function formatEditionTitle(bucket, tz) {
  return `Édition du ${new Date(bucket).toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: tz,
  })}`;
}

module.exports = { runTick, isRunning, resummarizeEdition };
