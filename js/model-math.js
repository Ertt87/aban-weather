import { ABAN_COORDS } from './station.js';
import { msToMph, convertPressure, NO_DIRECTION } from './physics.js';

export function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
}

export function toNum(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

const NO_PRESSURE = Object.freeze({ stationHpa: null, stationMm: null, mslHpa: null, mslMm: null });

/**
 * Station / sea-level pressure pair, or all-null when no source supplied either value.
 * convertPressure() alone would fall back to a standard 1013 hPa atmosphere, which then shows up
 * as a perfectly flat "forecast" line and as a fake baric jump where real data ends.
 */
export function resolvePressure(surfaceHpa, mslHpa, tempC) {
    const s = toNum(surfaceHpa);
    const m = toNum(mslHpa);
    if (s === null && m === null) return NO_PRESSURE;
    return convertPressure({ surfaceHpa: s, mslHpa: m, tempC, elevM: ABAN_COORDS.elev });
}

/** Wind record for sources that provide speed only (ensemble quantiles): no bearing is invented. */
function windSpeedOnly(windMs, gustMs) {
    return {
        windMs,
        windMph: msToMph(windMs),
        gustMs,
        gustMph: msToMph(gustMs),
        windDeg: null,
        windDirShort: NO_DIRECTION.s,
        windDirFull: NO_DIRECTION.f
    };
}

export function roundOne(value) {
    const n = toNum(value);
    return n === null ? null : +n.toFixed(1);
}

export function ensembleWind(row) {
    const speed = toNum(row?.windP50Ms);
    return windSpeedOnly(speed, speed === null ? null : roundOne(Math.max(speed * 1.5, row.windP90Ms ?? speed * 1.8)));
}

export function diffOrNull(a, b) {
    const x = toNum(a);
    const y = toNum(b);
    return x !== null && y !== null ? x - y : null;
}

export function weightedMean(entries) {
    let sumVW = 0;
    let sumW = 0;
    for (const e of entries) {
        if (!Number.isFinite(e.value) || !Number.isFinite(e.weight) || e.weight <= 0) continue;
        sumVW += e.value * e.weight;
        sumW += e.weight;
    }
    return sumW > 0 ? sumVW / sumW : null;
}

export function weightedTrimmedMean(entries, trimFrac = 0.2) {
    const valid = entries.filter((e) => Number.isFinite(e.value) && Number.isFinite(e.weight) && e.weight > 0);
    if (!valid.length) return null;
    if (valid.length === 1) return valid[0].value;
    if (valid.length === 2) {
        return (valid[0].value * valid[0].weight + valid[1].value * valid[1].weight) / (valid[0].weight + valid[1].weight);
    }
    const sorted = [...valid].sort((a, b) => a.value - b.value);
    const totalW = sorted.reduce((s, e) => s + e.weight, 0);
    const frac = valid.length === 3 ? 0.12 : trimFrac;
    const lowCut = totalW * frac;
    const highCut = totalW * (1 - frac);

    let cum = 0;
    let sumVW = 0;
    let sumW = 0;
    for (const e of sorted) {
        const segStart = cum;
        const segEnd = cum + e.weight;
        cum = segEnd;
        const overlap = Math.max(0, Math.min(segEnd, highCut) - Math.max(segStart, lowCut));
        if (overlap > 0) {
            sumVW += e.value * overlap;
            sumW += overlap;
        }
    }
    return sumW > 1e-9 ? sumVW / sumW : sorted[Math.floor(sorted.length / 2)].value;
}

export function enforceQuantiles(central, p10, p25, p75, p90, fallbackHalfSpread = 1.5) {
    if (central == null) return { p10: null, p25: null, p75: null, p90: null };
    const c = Number(central);
    let q25 = toNum(p25);
    let q10 = toNum(p10);
    let q75 = toNum(p75);
    let q90 = toNum(p90);

    q25 = q25 !== null ? Math.min(q25, c) : c - fallbackHalfSpread * 0.5;
    q10 = q10 !== null ? Math.min(q10, q25) : q25 - fallbackHalfSpread * 0.5;
    q75 = q75 !== null ? Math.max(q75, c) : c + fallbackHalfSpread * 0.5;
    q90 = q90 !== null ? Math.max(q90, q75) : q75 + fallbackHalfSpread * 0.5;

    return {
        p10: +q10.toFixed(1),
        p25: +q25.toFixed(1),
        p75: +q75.toFixed(1),
        p90: +q90.toFixed(1)
    };
}

export function normCdf(z) {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const d = 0.3989423 * Math.exp((-z * z) / 2);
    const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return z > 0 ? 1 - p : p;
}

export function quantileSorted(sorted, q) {
    if (!sorted.length) return null;
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) {
        return +(sorted[base] + rest * (sorted[base + 1] - sorted[base])).toFixed(1);
    }
    return +sorted[base].toFixed(1);
}
