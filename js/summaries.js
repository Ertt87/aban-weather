import { TEMP_QUANTILE_FIELDS, hasEnsembleRange } from './station.js';
import { cToF, msToMph, blendWindVectors, classifyPrecipPhase } from './physics.js';
import { toNum, roundOne } from './model-math.js';

export function hasDryWindow(day) {
    if (!Number.isFinite(day.precipMm) || day.precipMm >= 0.5) return false;
    if (Number.isFinite(day.dailyPrecipProbability)) return day.dailyPrecipProbability < 15;
    const hours = new Map((day.hours || []).map(slot => [slot.hour, slot]));
    for (let hour = 0; hour < 24; hour++) {
        const slot = hours.get(hour);
        if (!slot || !(Number.isFinite(slot.precipProb) ? slot.precipProb < 15 : slot.precipMm === 0)) return false;
    }
    return true;
}

export function buildPentadSummary(days) {
    if (!Array.isArray(days) || !days.length) return [];
    const pentads = [];
    for (let i = 0; i < days.length; i += 5) {
        const chunk = days.slice(i, i + 5).filter(d => d.hasForecast !== false);
        if (!chunk.length) continue;
        const n = chunk.length;
        const first = chunk[0];
        const last = chunk[n - 1];
        const avg = (fn) => +(chunk.reduce((s, d) => s + (toNum(fn(d)) ?? 0), 0) / n).toFixed(1);
        // Mean over the days that actually carry the value; null when none do (nothing is invented)
        const avgAvailable = (fn, decimals = 1) => {
            const vals = chunk.map((d) => toNum(fn(d))).filter((v) => v !== null);
            return vals.length ? +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(decimals) : null;
        };

        const maxC = avgAvailable(d => d.maxC);
        const minC = avgAvailable(d => d.minC);
        const extreme = (field, fn) => {
            const values = chunk.map(d => d[field]).filter(Number.isFinite);
            return values.length ? fn(...values) : null;
        };
        const absMaxC = extreme('maxC', Math.max);
        const absMinC = extreme('minC', Math.min);
        const meanC = maxC === null || minC === null ? null : roundOne((maxC + minC) / 2);

        const wind = blendWindVectors(
            chunk.map((d) => ({ speedMs: d.windMs, gustMs: d.gustMs, dirDeg: d.windDeg ?? null, weight: 1 }))
        );
        const complete = chunk.length === Math.min(5, days.length - i);
        const completeSum = field => complete && chunk.every(d => Number.isFinite(d[field]))
            ? +chunk.reduce((sum, d) => sum + d[field], 0).toFixed(2) : null;
        const precipMm = completeSum('precipMm');
        const period = first.precipWindows?.[n];
        const continuous = complete && chunk.every((d,j) =>
            Date.parse(d.isoDate) === Date.parse(first.isoDate) + j * 86400000 &&
            d.retainedAtIso === first.retainedAtIso);
        const precipP75Mm = !continuous ? null : n === 1 ? first.precipP75Mm ?? null :
            period?.end === last.isoDate && period.count >= 2 && Number.isFinite(period.p75) ? period.p75 : null;
        const snowMm = completeSum('snowMm');
        const rainMm = completeSum('rainMm');

        const startDay = first.dateStr.split(' ')[0];
        const endParts = last.dateStr.split(' ');
        const label = n === 1
            ? first.dateStr
            : first.dateStr.split(' ')[1] === endParts[1]
            ? `${startDay}–${endParts[0]} ${endParts[1]}`
            : `${first.dateStr}–${last.dateStr}`;

        const ranges = Object.fromEntries(TEMP_QUANTILE_FIELDS.map(key => [
            key, chunk.every(d => Number.isFinite(d[key])) ? avg(d => d[key]) : null
        ]));
        const kinds = new Set(chunk.map(d => hasEnsembleRange(d) ? 'ensemble' : d.temperatureRange?.kind === 'estimate' ? 'estimate' : 'unknown'));
        const temperatureRange = kinds.size === 1 && kinds.has('ensemble')
            ? { kind: 'ensemble', sources: [...new Set(chunk.flatMap(d => d.temperatureRange.sources || []))] }
            : { kind: kinds.size === 1 ? [...kinds][0] : 'mixed' };

        const repZone = chunk[Math.floor(n / 2)].zone;

        // Sharpest day-to-day pressure change inside the period (signed). A first-to-last
        // difference over five days is not a 24-hour jump and must not be labelled as one.
        function peakDelta(key) {
            const values = chunk.map(day => toNum(day[key])).filter(Number.isFinite);
            return values.reduce((best, value) => best === null || Math.abs(value) > Math.abs(best) ? value : best, null);
        }
        const peakDeltaP = peakDelta('deltaP24hMm');

        // Per-model mean Max / Min so the model lines survive pentad grouping
        const modelBreakdown = {};
        const modelIds = new Set();
        for (const d of chunk) {
            for (const k of Object.keys(d.modelBreakdown || {})) modelIds.add(k);
        }
        for (const mId of modelIds) {
            const mMax = avgAvailable((d) => d.modelBreakdown?.[mId]?.maxC);
            const mMin = avgAvailable((d) => d.modelBreakdown?.[mId]?.minC);
            if (mMax !== null || mMin !== null) modelBreakdown[mId] = { maxC: mMax, minC: mMin };
        }
        const meanPhase = classifyPrecipPhase(meanC, Math.round(avg((d) => d.humidity ?? 70)), precipMm, avgAvailable(d => d.soil0C));
        const snowKnown = chunk.filter((d) => Number.isFinite(d.snowDepthCm));
        const snowDepthCm = snowKnown.length ? +Math.max(...snowKnown.map((d) => d.snowDepthCm)).toFixed(1) : null;

        pentads.push({
            id: first.id,
            pentadId: `pentad_${first.isoDate}`,
            pentadIndex: pentads.length,
            startIso: first.isoDate,
            endIso: last.isoDate,
            isoDate: first.isoDate,
            dayCount: n,
            label,
            dateStr: label,
            dayShort: `${n}д`,
            zone: repZone,
            confidencePct: null,
            temperatureRange,
            maxC,
            maxF: cToF(maxC),
            minC,
            minF: cToF(minC),
            absMaxC,
            absMinC,
            meanC,
            ...ranges,
            climMaxC: avg((d) => d.climMaxC),
            climMinC: avg((d) => d.climMinC),
            climAnomalyC: avgAvailable(d => d.climAnomalyC),
            humidity: avgAvailable(d => d.humidity, 0),
            precipMm,
            precipP75Mm,
            precipMemberCount: precipP75Mm === null ? null : period?.count ?? first.precipMemberCount,
            snowMm,
            rainMm,
            precipDay: complete && chunk.every(d => Number.isFinite(d.precipDay)) ? extreme('precipDay', Math.max) : null,
            precipDayType: meanC === null || precipMm === null ? null : meanPhase.potentialShortRu,
            precipPhase: precipMm === null || meanC === null ? null : meanPhase.phase,
            snowDepthCm,
            snowKnownDays: snowKnown.length,
            windMs: wind.windMs,
            windMph: wind.windMph,
            gustMs: extreme('gustMs', Math.max),
            gustMph: msToMph(extreme('gustMs', Math.max)),
            windDeg: wind.windDeg,
            windDirShort: wind.windDirShort,
            soil0C: avgAvailable(d => d.soil0C),
            soil6C: avgAvailable(d => d.soil6C),
            soil18C: avgAvailable(d => d.soil18C),
            soil54C: avgAvailable(d => d.soil54C),
            dewPointC: avgAvailable(d => d.dewPointC),
            pressureStationMm: avgAvailable((d) => d.pressureStationMm, 0),
            pressureMslMm: avgAvailable((d) => d.pressureMslMm, 0),
            deltaMslP24hMm: peakDelta('deltaMslP24hMm'),
            deltaP24hMm: peakDeltaP !== null ? Math.round(peakDeltaP) : null,
            dataQuality: {
                soilEstimated: chunk.some((d) => d.dataQuality?.soilEstimated),
                soilEstimatedByDepth: Object.fromEntries(['soil0C','soil6C','soil18C','soil54C'].map(key =>
                    [key, chunk.some(d => d.dataQuality?.soilEstimatedByDepth?.[key] ?? d.dataQuality?.soilEstimated)])),
                snowEstimated: snowKnown.some((d) => d.dataQuality?.snowEstimated),
                humidityEstimated: chunk.some((d) => d.dataQuality?.humidityEstimated || !Number.isFinite(d.humidity)),
                hasPressure: chunk.some((d) => toNum(d.pressureStationMm) !== null),
                hasWindDirection: wind.windDeg !== null,
                ensembleBacked: chunk.some((d) => d.dataQuality?.ensembleBacked !== false)
            },
            modelBreakdown,
            dayIds: chunk.map((d) => d.id)
        });
    }
    return pentads;
}
