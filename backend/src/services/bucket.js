/**
 * Daily edition bucket at 18:00 in the configured timezone (Salad GPU start).
 * Before 18:00, the current bucket is yesterday 18:00; from 18:00 onward it is today 18:00.
 * Returns an ISO string of that wall-clock instant in UTC.
 */

const EDITION_HOUR = 18;
/** GPU is up from 18:00 inclusive to 09:00 exclusive (Europe/Paris). */
const GPU_START_HOUR = 18;
const GPU_END_HOUR = 9;

function resolveTz(timeZone) {
  return timeZone || require('./settings').get().timezone || 'Europe/Paris';
}

function getTzParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type) => {
    const part = parts.find((p) => p.type === type);
    return part ? parseInt(part.value, 10) : 0;
  };

  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') === 24 ? 0 : get('hour'),
  };
}

function offsetMinutesAt(provisional, timeZone) {
  const offsetStr = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'longOffset',
  }).formatToParts(provisional).find((p) => p.type === 'timeZoneName')?.value || 'GMT+01:00';
  const m = offsetStr.match(/([+-])(\d{2}):(\d{2})/);
  return m
    ? (m[1] === '-' ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10))
    : 60;
}

function wallClockToIso(year, month, day, hour, timeZone) {
  const provisional = new Date(Date.UTC(year, month - 1, day, hour, 0, 0, 0));
  const offsetMinutes = offsetMinutesAt(provisional, timeZone);
  return new Date(provisional.getTime() - offsetMinutes * 60 * 1000).toISOString();
}

function floorToDailyBucket(date, timeZone) {
  const tz = resolveTz(timeZone);
  const { year, month, day, hour } = getTzParts(date, tz);

  let y = year;
  let m = month;
  let d = day;
  if (hour < EDITION_HOUR) {
    const prev = new Date(Date.UTC(year, month - 1, day - 1));
    y = prev.getUTCFullYear();
    m = prev.getUTCMonth() + 1;
    d = prev.getUTCDate();
  }

  return wallClockToIso(y, m, d, EDITION_HOUR, tz);
}

function inGpuWindow(date, timeZone) {
  const tz = resolveTz(timeZone);
  const { hour } = getTzParts(date, tz);
  return hour >= GPU_START_HOUR || hour < GPU_END_HOUR;
}

// Backward-compatible alias used by older comments/call sites.
function floorTo6hBucket(date, timeZone) {
  return floorToDailyBucket(date, timeZone);
}

module.exports = {
  floorToDailyBucket,
  floorTo6hBucket,
  inGpuWindow,
  EDITION_HOUR,
  GPU_START_HOUR,
  GPU_END_HOUR,
};
