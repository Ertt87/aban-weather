import { localHourStart, localParts, precipInterval, sumPrecipIntervals, weatherTimeMs } from './precipitation.js';

function round1(val) {
  return Number.isFinite(val) ? Math.round(val * 10) / 10 : null;
}

// ============================================================================
// OPEN-METEO 35-DAY ENSEMBLE & QUANTILE AGGREGATION
// ============================================================================
function quantile(sorted, q) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1] !== undefined ? sorted[base + 1] : sorted[base];
  return sorted[base] + rest * (next - sorted[base]);
}

function classifyEnsembleKey(key) {
  if (/^temperature_2m_max(?:_member\d+)?(?:_.*)?$/.test(key)) return 'maxVals';
  if (/^temperature_2m_min(?:_member\d+)?(?:_.*)?$/.test(key)) return 'minVals';
  if (/^precipitation_sum(?:_member\d+)?(?:_.*)?$/.test(key)) return 'precipVals';
  if (/^wind_speed_10m_max(?:_member\d+)?(?:_.*)?$/.test(key)) return 'windVals';
  return null;
}

function createBucket() {
  return { maxVals: [], minVals: [], precip: new Map(), windVals: [], sources: new Set(), hasDailyTemp: false, hasDailyWind: false };
}

// A trajectory is local to one provider payload and one member. Compute the
// rolling sums before discarding the member arrays. A missing day ends a run.
function periodQuantiles(byDate, isoDate) {
  const totals = new Map(byDate.get(isoDate).precip);
  const windows = {};
  for (let length = 2; length <= 5 && totals.size >= 2; length++) {
    const end = new Date(Date.parse(isoDate) + (length - 1) * 86400000).toISOString().slice(0,10);
    const next = byDate.get(end)?.precip;
    if (!next) break;
    for (const [id, sum] of totals) {
      if (!next.has(id)) totals.delete(id);
      else totals.set(id, sum + next.get(id));
    }
    if (totals.size >= 2) {
      const values = [...totals.values()].sort((x,y) => x-y);
      windows[length] = { end, count: totals.size, p75: round1(quantile(values, 0.75)) };
    }
  }
  return windows;
}

function addSixHourlyToDailyBuckets(sixHourly, byDate, source, seriesId) {
  const times = sixHourly?.time;
  if (!Array.isArray(times) || !times.length) return;

  const tempKeys = Object.keys(sixHourly).filter((k) => /^temperature_2m(?:_member\d+)?(?:_.*)?$/.test(k));
  const precipKeys = Object.keys(sixHourly).filter((k) => /^precipitation(?:_member\d+)?(?:_.*)?$/.test(k));
  const windKeys = Object.keys(sixHourly).filter((k) => /^wind_speed_10m(?:_member\d+)?(?:_.*)?$/.test(k));

  const dayMemberAcc = new Map();
  const ensureMember = (isoDate, key) => {
    let dm = dayMemberAcc.get(isoDate);
    if (!dm) {
      dm = new Map();
      dayMemberAcc.set(isoDate, dm);
    }
    let rec = dm.get(key);
    if (!rec) {
      rec = { max: -Infinity, min: Infinity, precip: [], wind: -Infinity };
      dm.set(key, rec);
    }
    return rec;
  };

  for (let i = 0; i < times.length; i++) {
    const isoDate = String(times[i]).slice(0, 10);
    for (const k of tempKeys) {
      const v = sixHourly[k]?.[i];
      if (v !== null && v !== undefined && Number.isFinite(Number(v))) {
        const suffix = k.replace(/^temperature_2m/, '');
        const m = ensureMember(isoDate, suffix);
        const n = Number(v);
        if (n > m.max) m.max = n;
        if (n < m.min) m.min = n;
      }
    }
    for (const k of precipKeys) {
      const v = sixHourly[k]?.[i];
      if (v !== null && v !== undefined && Number.isFinite(Number(v))) {
        const suffix = k.replace(/^precipitation/, '');
        const start = weatherTimeMs(times[i]) - 6 * 3_600_000;
        const block = precipInterval(start, 6, Number(v));
        if (block) ensureMember(localParts(start).isoDate, suffix).precip.push(block);
      }
    }
    for (const k of windKeys) {
      const v = sixHourly[k]?.[i];
      if (v !== null && v !== undefined && Number.isFinite(Number(v))) {
        const suffix = k.replace(/^wind_speed_10m/, '');
        const m = ensureMember(isoDate, suffix);
        const n = Number(v);
        if (n > m.wind) m.wind = n;
      }
    }
  }

  for (const [isoDate, members] of dayMemberAcc.entries()) {
    let bucket = byDate.get(isoDate);
    if (!bucket) {
      bucket = createBucket();
      byDate.set(isoDate, bucket);
    }
    for (const [member, m] of members) {
      if (source && (m.max > -Infinity || m.min < Infinity)) bucket.sources.add(source);
      if (m.max > -Infinity) bucket.maxVals.push(m.max);
      if (m.min < Infinity) bucket.minVals.push(m.min);
      const amount = sumPrecipIntervals(m.precip, localHourStart(isoDate, 0), 24).mm;
      if (amount !== null) bucket.precip.set(seriesId + ':' + member, amount);
      if (m.wind > -Infinity) bucket.windVals.push(m.wind);
    }
  }
}

export function aggregateEnsembleQuantiles(entries) {
  const byDate = new Map();
  const sources = [];

  for (const [seriesId, entry] of (entries || []).entries()) {
    if (!entry || !entry.payload) continue;
    const { source, payload } = entry;
    if (source && !sources.includes(source)) sources.push(source);

    if (payload.daily && Array.isArray(payload.daily.time)) {
      const times = payload.daily.time;
      const keysByBucket = [];
      for (const [k, arr] of Object.entries(payload.daily)) {
        if (k === 'time' || !Array.isArray(arr)) continue;
        const field = classifyEnsembleKey(k);
        if (field) keysByBucket.push([field, arr, k]);
      }

      for (let i = 0; i < times.length; i++) {
        const isoDate = String(times[i]).slice(0, 10);
        let bucket = byDate.get(isoDate);
        if (!bucket) {
          bucket = createBucket();
          byDate.set(isoDate, bucket);
        }
        for (const [field, arr, key] of keysByBucket) {
          const val = arr[i];
          if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
            if (field === 'precipVals') {
              if (val !== '' && Number(val) >= 0) bucket.precip.set(seriesId + ':' + key, Number(val));
              continue;
            }
            bucket[field].push(Number(val));
            if (field === 'maxVals' || field === 'minVals') bucket.hasDailyTemp = true;
            if (field === 'windVals') bucket.hasDailyWind = true;
            if (source && (field === 'maxVals' || field === 'minVals')) bucket.sources.add(source);
          }
        }
      }
    } else if (payload.six_hourly && Array.isArray(payload.six_hourly.time)) {
      addSixHourlyToDailyBuckets(payload.six_hourly, byDate, source, seriesId);
    }
  }

  const sortedDates = [...byDate.keys()].sort();
  const dailyQuantiles = [];

  for (const isoDate of sortedDates) {
    const b = byDate.get(isoDate);
    const maxS = [...b.maxVals].sort((a, c) => a - c);
    const minS = [...b.minVals].sort((a, c) => a - c);
    const pS = [...b.precip.values()].sort((a, c) => a - c);
    const wS = [...b.windVals].sort((a, c) => a - c);

    if (!maxS.length && !minS.length && !pS.length && !wS.length) continue;

    const maxP10C = round1(quantile(maxS, 0.1));
    const maxP25C = round1(quantile(maxS, 0.25));
    const maxP50C = round1(quantile(maxS, 0.5));
    const maxP75C = round1(quantile(maxS, 0.75));
    const maxP90C = round1(quantile(maxS, 0.9));

    const minP10C = round1(quantile(minS, 0.1));
    const minP25C = round1(quantile(minS, 0.25));
    const minP50C = round1(quantile(minS, 0.5));
    const minP75C = round1(quantile(minS, 0.75));
    const minP90C = round1(quantile(minS, 0.9));

    const precipP50Mm = round1(quantile(pS, 0.5));
    const precipP75Mm = round1(quantile(pS, 0.75));
    const precipP90Mm = round1(quantile(pS, 0.9));

    const windP50Ms = round1(quantile(wS, 0.5));
    const windP90Ms = round1(quantile(wS, 0.9));

    const probBelowMinus20 = minS.length
      ? Math.round((minS.filter((v) => v <= -20).length / minS.length) * 100)
      : null;
    const probPrecipOver5 = pS.length
      ? Math.round((pS.filter((v) => v >= 5).length / pS.length) * 100)
      : null;

    dailyQuantiles.push({
      isoDate,
      maxP10C,
      maxP25C,
      maxP50C,
      maxP75C,
      maxP90C,
      minP10C,
      minP25C,
      minP50C,
      minP75C,
      minP90C,
      precipP50Mm,
      precipMemberCount: pS.length,
      precipWindows: periodQuantiles(byDate, isoDate),
      precipP75Mm,
      precipP90Mm,
      windP50Ms,
      windP90Ms,
      probBelowMinus20,
      probPrecipOver5,
      dailyBasis: b.hasDailyTemp ? '00-24' : 'six_hourly',
      windStat: wS.length ? (b.hasDailyWind ? 'max' : 'six_hourly_max') : null,
      memberCount: Math.max(maxS.length, minS.length),
      temperatureMemberCount: Math.min(maxS.length, minS.length),
      sources: [...b.sources],
    });
  }

  return { sources, dailyQuantiles };
}

/**
 * Appends fallback quantile days for dates the primary aggregate does not cover.
 * Primary days are never altered, so coarser fallback members cannot dilute them.
 */
export function mergeQuantileFallback(primary, fallback) {
  const base = primary && Array.isArray(primary.dailyQuantiles) ? primary : { sources: [], dailyQuantiles: [] };
  const extra = fallback && Array.isArray(fallback.dailyQuantiles) ? fallback.dailyQuantiles : [];
  const covered = new Set(base.dailyQuantiles.map((d) => d.isoDate));
  const added = extra.filter((d) => d && d.isoDate && !covered.has(d.isoDate)).map(day => ({
    ...day,
    // A seasonal trajectory may only be used if all its days were actually selected.
    precipWindows: Object.fromEntries(Object.entries(day.precipWindows || {}).filter(([, range]) =>
      ![...covered].some(date => date >= day.isoDate && date <= range.end)))
  }));
  if (!added.length) return base;

  const sources = [...(base.sources || [])];
  for (const src of fallback.sources || []) {
    if (!sources.includes(src)) sources.push(src);
  }
  return {
    sources,
    dailyQuantiles: [...base.dailyQuantiles, ...added].sort((a, b) =>
      a.isoDate < b.isoDate ? -1 : a.isoDate > b.isoDate ? 1 : 0
    ),
  };
}
