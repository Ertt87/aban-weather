import { TIME_WINDOWS, SHIFT_START, SHIFT_END } from './station.js';
import { cToF } from './physics.js';
import { localHourStart, sumPrecipIntervals } from './precipitation.js';

const CLOCK = Array.from({ length: 24 }, (_, h) => h);
const NIGHT_LENGTH = 24 - SHIFT_END + SHIFT_START;

// A missing hour must not pull in an earlier reading or the next available date.
export function nightSlots(day, next) {
    const consecutive = day.retainedAtIso === next?.retainedAtIso && next?.hasForecast !== false &&
        Date.parse(next?.isoDate) - Date.parse(day.isoDate) === 86400000;
    const evening = (day.hours || []).filter(h => h.hour >= SHIFT_END);
    const morning = consecutive ? (next.hours || []).filter(h => h.hour < SHIFT_START) : [];
    return [...evening, ...morning];
}

export function completePrecipSum(hours) {
    return hours.length && hours.every(h => Number.isFinite(h.precipMm))
        ? +hours.reduce((sum, h) => sum + h.precipMm, 0).toFixed(2) : null;
}

function summarize(activeHours, expected, requireComplete) {
    const unique = new Set(activeHours.map(h => h.hour)).size === activeHours.length;
    const covered = unique && expected > 0 && activeHours.length === expected;
    const values = key => {
        const vs = activeHours.filter(h => !h.isSynthetic && Number.isFinite(h[key])).map(h => h[key]);
        return requireComplete && (!covered || vs.length !== expected) ? [] : vs;
    };
    const mean = vs => vs.length ? +(vs.reduce((sum, v) => sum + v, 0) / vs.length).toFixed(1) : null;
    const temps = values('tempC');
    const gusts = values('gustMs');
    const probabilities = activeHours.map(h => h.precipProb).filter(Number.isFinite);
    const avgC = mean(temps);
    return {
        avgC, avgF: cToF(avgC),
        minC: temps.length ? Math.min(...temps) : null,
        maxC: temps.length ? Math.max(...temps) : null,
        avgWindMs: mean(values('windMs')),
        maxGustMs: gusts.length ? Math.max(...gusts) : null,
        maxPrecipProb: probabilities.length && (!requireComplete || (covered && probabilities.length === expected))
            ? Math.max(...probabilities) : null,
        sumPrecipMm: covered ? completePrecipSum(activeHours) : null,
        temperatureHours: activeHours.filter(h => !h.isSynthetic && Number.isFinite(h.tempC)).length,
        expectedHours: expected
    };
}

// Save only aggregates. Neither the serialized forecast nor the archive duplicates next-day slots.
export function nightSummary(day, next) {
    const slots = nightSlots(day, next);
    const summary = summarize(slots, NIGHT_LENGTH, true);
    const sameOrigin = day.retainedAtIso === next?.retainedAtIso;
    const reports = [day, sameOrigin ? next : null].flatMap(d => [
        ...(Array.isArray(d?.precipBlocks) ? d.precipBlocks : []),
        ...(d?.hours || []).map(h => h.precipInterval)
    ]);
    const start = localHourStart(day.isoDate, SHIFT_END);
    const precip = sumPrecipIntervals(reports, start, NIGHT_LENGTH);
    summary.sumPrecipMm = precip.mm;
    return {
        nextNightStats: summary, nextNightComplete: summary.temperatureHours === NIGHT_LENGTH,
        nextNightMinC: summary.minC, nextNightMaxC: summary.maxC,
        nextNightMinF: cToF(summary.minC), nextNightMaxF: cToF(summary.maxC),
        nextNightPrecip: precip, nextNightPrecipMm: precip.mm, nextNightPrecipProb: summary.maxPrecipProb
    };
}

export function computeDayWindowStats(day, key = 'full', next) {
    const hours = Array.isArray(day?.hours) ? day.hours : [];
    if (key === 'night' && day) {
        const slots = nightSlots(day, next);
        const stats = next || !day.nextNightStats ? nightSummary(day, next).nextNightStats : day.nextNightStats;
        return { hours: slots, activeHours: slots, ...stats };
    }
    const window = TIME_WINDOWS[key] || TIME_WINDOWS.full;
    const activeHours = hours.filter(h => window.isHourActive(h.hour, day));
    const expected = CLOCK.filter(h => window.isHourActive(h, day)).length;
    const stats = summarize(activeHours, expected, false);
    if (key === 'day_shift') stats.sumPrecipMm = day?.dayShiftPrecip?.mm ?? stats.sumPrecipMm;
    return { hours, activeHours, ...stats };
}
