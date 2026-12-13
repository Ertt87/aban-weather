import { localHourStart, localParts } from './precipitation.js';
import { isFreezingReport, stormPriority } from './weather.js';

const HOUR = 3600000;
const MIN_GUST_COVERAGE = 0.5;
export const operations = ['Кошение и подбор', 'Уборка', 'Опрыскивание', 'Наружные работы', 'Выезд техники'];

// Compare full hours to user-defined limits. Unknown values, stale days and
// explicit hazards break a run. A match cannot attest to soil trafficability.
export function findWorkWindows(days, clock, limits) {
  const { duration, horizon, minC, maxC, rain, gust, wind, humidity } = limits;
  if (![48,72].includes(horizon) || !Number.isInteger(duration) || duration < 1 || duration > horizon ||
      ![minC,maxC,rain,gust].every(Number.isFinite) || minC > maxC || rain < 0 || gust < 0 ||
      (wind != null && !(Number.isFinite(wind) && wind >= 0)) ||
      (humidity != null && !(Number.isFinite(humidity) && humidity >= 0 && humidity <= 100))) {
    throw new Error('Проверьте ограничения и длительность. Минимум не должен превышать максимум.');
  }
  const index = new Map();
  for (const day of days) {
    if (day.isArchive || day.retainedAtIso || day.hasForecast !== true) continue;
    for (const h of day.hours || []) index.set(localHourStart(day.isoDate,h.hour), h);
  }
  const start = localHourStart(clock.isoDate,clock.hour+1);
  const matches = [];
  let run = [];
  const counts = { missing:0, hazard:0, outside:0 };
  function finish() {
    if (run.length >= duration) {
      matches.push({
        from: localParts(run[0].ms), to: localParts(run.at(-1).ms + HOUR), length:run.length,
        minC: Math.min(...run.map(r=>r.h.tempC)), maxC: Math.max(...run.map(r=>r.h.tempC)),
        rain: +run.reduce((s,r)=>s+r.h.precipMm,0).toFixed(2),
        gust: Math.max(...run.map(r=>r.h.gustMs)),
        wind: wind == null ? null : Math.max(...run.map(r=>r.h.windMs)),
        humidity: humidity == null ? null : Math.min(...run.map(r=>r.h.humidity))
      });
    }
    run = [];
  }
  for (let i=0;i<horizon;i++) {
    const ms = start + i*HOUR;
    const h = index.get(ms);
    if (!h || h.isSynthetic) {
      counts.missing++;
    } else if (h.weather?.freezingReported || isFreezingReport(h.weather) || stormPriority(h.weather) ||
               h.precipPhase === 'freezing_rain') {
      counts.hazard++;
    } else if ((Number.isFinite(h.tempC) && (h.tempC < minC || h.tempC > maxC)) ||
               (Number.isFinite(h.precipMm) && h.precipMm > rain) ||
               (Number.isFinite(h.gustMs) && h.gustMs > gust) ||
               (Number.isFinite(h.windMs) && h.windMs > gust) ||
               (wind != null && Number.isFinite(h.windMs) && h.windMs > wind) ||
               (humidity != null && !h.humidityEstimated && Number.isFinite(h.humidity) && h.humidity < humidity)) {
      counts.outside++;
    } else {
      const gustCoverage = Number.isFinite(h.gustCoverage) ? h.gustCoverage : (h.gustReported ? 1 : 0);
      const gustConsistent = h.gustConsistent !== false && Number.isFinite(h.windMs) && Number.isFinite(h.gustMs) && h.gustMs >= h.windMs;
      if (!h.gustReported || ![h.tempC,h.precipMm,h.windMs,h.gustMs].every(Number.isFinite) ||
          gustCoverage < MIN_GUST_COVERAGE || !gustConsistent ||
          (humidity != null && (!Number.isFinite(h.humidity) || h.humidityEstimated))) {
        counts.missing++;
      } else {
        run.push({ms,h});
        continue;
      }
    }
    finish();
  }
  finish();
  return { matches, counts, covered: horizon-counts.missing, horizon };
}
