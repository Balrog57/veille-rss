/**
 * Runtime settings persisted to data/settings.json.
 * Admin can change these from the dashboard without restarting the backend.
 */
const fs = require('fs');
const path = require('path');

const SETTINGS_PATH = process.env.SETTINGS_PATH || path.join(__dirname, '..', '..', 'data', 'settings.json');

const DAILY_CRON_EXPR = '0 18 * * *';
const LEGACY_MULTI_TICK_CRONS = new Set([
  '0 */6 * * *',
  '0 0,6,12,18 * * *',
  '0 8,18 * * *',
]);

const DEFAULTS = {
  timezone: process.env.TZ || 'Europe/Paris',
  cronExpr: process.env.CRON_EXPR || DAILY_CRON_EXPR,
  retentionDays: parseInt(process.env.RETENTION_DAYS, 10) || 300,
};

let current = null;

function load() {
  try {
    const raw = fs.readFileSync(SETTINGS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    current = { ...DEFAULTS, ...parsed };
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('[Settings] Failed to load settings, using defaults:', err.message);
    }
    current = { ...DEFAULTS };
  }
  migrateLegacyCron();
  return current;
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(current, null, 2));
  } catch (err) {
    console.error('[Settings] Failed to save settings:', err.message);
  }
}

function migrateLegacyCron() {
  if (!LEGACY_MULTI_TICK_CRONS.has(current.cronExpr)) return;
  console.log(`[Settings] Migrating cron "${current.cronExpr}" → "${DAILY_CRON_EXPR}" (Salad GPU 18h–9h)`);
  current.cronExpr = DAILY_CRON_EXPR;
  persist();
}

function save(updates) {
  current = { ...current, ...updates };
  // Validate
  if (current.retentionDays < 1) current.retentionDays = 1;
  if (current.retentionDays > 3650) current.retentionDays = 3650;
  persist();
  return current;
}

function get() {
  if (!current) load();
  return current;
}

// Load on require
load();

module.exports = { get, load, save, DEFAULTS, SETTINGS_PATH, DAILY_CRON_EXPR };
