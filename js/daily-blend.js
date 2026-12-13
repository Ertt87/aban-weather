import { blendWindVectors } from './physics.js';
import { completePrecipSum } from './windows.js';
import { clamp, toNum, roundOne, ensembleWind, weightedMean, weightedTrimmedMean, enforceQuantiles, quantileSorted } from './model-math.js';

export function blendDay({ modelSourcesForDay, rawArchiveDay, mos, damping, realHours, zone,
    ensQ, isArchive, offsetFromToday, clim, precipByHour }) {
    // ------------------------------------------------------------------------
    // Aggregate Daily Extremes & Zone Blending
    // ------------------------------------------------------------------------
    const maxEntries = [];
    const minEntries = [];
    const precipEntries = [];
    const windDaySamples = [];
    const rawMaxVals = [];
    const rawMinVals = [];

    for (const ms of modelSourcesForDay) {
        const d = ms.dailyRec;
        const mosM = mos?.models?.[ms.modelId];
        const dayBias = mosM && mosM.samples >= 12 ? mosM.dayBiasC : 0;
        const nightBias = mosM && mosM.samples >= 12 ? mosM.nightBiasC : 0;

        let mMax = d?.maxC ?? null;
        let mMin = d?.minC ?? null;
        if ((mMax === null || mMin === null) && ms.hourlyMap?.size) {
            const ts = [...ms.hourlyMap.values()].map((x) => x.tempC).filter((v) => v !== null);
            if (ts.length) {
                if (mMax === null) mMax = Math.max(...ts);
                if (mMin === null) mMin = Math.min(...ts);
            }
        }
        if (mMax !== null) {
            maxEntries.push({ value: mMax - dayBias * damping, weight: ms.weight });
            rawMaxVals.push(mMax - dayBias * damping);
        }
        if (mMin !== null) {
            minEntries.push({ value: mMin - nightBias * damping, weight: ms.weight });
            rawMinVals.push(mMin - nightBias * damping);
        }
        if (d?.precipMm !== null && d?.precipMm !== undefined) {
            precipEntries.push({ value: d.precipMm, weight: ms.weight });
        }
        if (d?.windMs !== null && d?.windMs !== undefined) {
            windDaySamples.push({
                speedMs: d.windMs,
                gustMs: d.gustMs ?? d.windMs * 1.65,
                dirDeg: d.windDeg ?? null,
                weight: ms.weight
            });
        }
    }

    if (rawArchiveDay) {
        if (toNum(rawArchiveDay.maxC) !== null) maxEntries.push({ value: toNum(rawArchiveDay.maxC), weight: 1.0 });
        if (toNum(rawArchiveDay.minC) !== null) minEntries.push({ value: toNum(rawArchiveDay.minC), weight: 1.0 });
        if (toNum(rawArchiveDay.precipMm) !== null) precipEntries.push({ value: toNum(rawArchiveDay.precipMm), weight: 1.0 });
        if (toNum(rawArchiveDay.windMs) !== null) {
            windDaySamples.push({
                speedMs: toNum(rawArchiveDay.windMs),
                gustMs: toNum(rawArchiveDay.gustMs) ?? toNum(rawArchiveDay.windMs) * 1.6,
                dirDeg: toNum(rawArchiveDay.windDeg),
                weight: 1.0
            });
        }
    }

    let detMaxC = weightedTrimmedMean(maxEntries);
    let detMinC = weightedTrimmedMean(minEntries);
    if (detMaxC === null && realHours.length) {
        detMaxC = Math.max(...realHours.map((h) => h.tempC));
    }
    if (detMinC === null && realHours.length) {
        detMinC = Math.min(...realHours.map((h) => h.tempC));
    }

    let maxC;
    let minC;
    let maxQ;
    let minQ;
    let precipMm;
    let precipP75Mm;
    let windObj;

    if (zone === 'subseasonal') {
        const t = clamp((offsetFromToday - 16) / 18, 0, 1);
        const alpha = 0.82 - t * (0.82 - 0.38); // 0.82 -> 0.38
        const rawP50Max = toNum(ensQ?.maxP50C) ?? detMaxC;
        const rawP50Min = toNum(ensQ?.minP50C) ?? detMinC;

        maxC = rawP50Max === null ? null : +(alpha * rawP50Max + (1 - alpha) * clim.climMaxC).toFixed(1);
        minC = rawP50Min === null ? null : +(alpha * rawP50Min + (1 - alpha) * clim.climMinC).toFixed(1);
        if (minC !== null && maxC !== null && minC > maxC) {
            const mid = +((maxC + minC) / 2).toFixed(1);
            maxC = +(mid + 0.5).toFixed(1);
            minC = +(mid - 0.5).toFixed(1);
        }

        const regQ = (qVal, climBase, climOffset) => {
            const v = toNum(qVal);
            if (v === null) return null;
            return +(alpha * v + (1 - alpha) * (climBase + climOffset)).toFixed(1);
        };
        const halfSpread = 2.8 + t * 2.2;
        maxQ = enforceQuantiles(
            maxC,
            regQ(ensQ?.maxP10C, clim.climMaxC, -4.5),
            regQ(ensQ?.maxP25C, clim.climMaxC, -2.2),
            regQ(ensQ?.maxP75C, clim.climMaxC, 2.2),
            regQ(ensQ?.maxP90C, clim.climMaxC, 4.5),
            halfSpread
        );
        minQ = enforceQuantiles(
            minC,
            regQ(ensQ?.minP10C, clim.climMinC, -5.0),
            regQ(ensQ?.minP25C, clim.climMinC, -2.5),
            regQ(ensQ?.minP75C, clim.climMinC, 2.5),
            regQ(ensQ?.minP90C, clim.climMinC, 5.0),
            halfSpread + 0.5
        );

        const rawPrecip = toNum(ensQ?.precipP50Mm) ?? weightedMean(precipEntries);
        precipMm = rawPrecip === null ? null : +(Math.max(0, alpha * rawPrecip + (1 - alpha) * clim.climPrecipMm)).toFixed(1);
        precipP75Mm = precipMm === null ? toNum(ensQ?.precipP75Mm) : +(Math.max(precipMm, toNum(ensQ?.precipP75Mm) ?? precipMm * 1.6)).toFixed(1);
        windObj = windDaySamples.length ? blendWindVectors(windDaySamples) : ensembleWind(ensQ);
    } else if (zone === 'extended_ensemble') {
        const t = clamp((offsetFromToday - 10) / 5, 0, 1);
        const wDet = 0.65 - 0.25 * t; // 0.65 -> 0.40 deterministic 16d weight
        const ensMax = toNum(ensQ?.maxP50C);
        const ensMin = toNum(ensQ?.minP50C);

        if (detMaxC !== null && ensMax !== null) {
            maxC = +(wDet * detMaxC + (1 - wDet) * ensMax).toFixed(1);
        } else {
            maxC = roundOne(detMaxC ?? ensMax);
        }
        if (detMinC !== null && ensMin !== null) {
            minC = +(wDet * detMinC + (1 - wDet) * ensMin).toFixed(1);
        } else {
            minC = roundOne(detMinC ?? ensMin);
        }
        if (minC !== null && maxC !== null && minC > maxC) {
            const mid = +((maxC + minC) / 2).toFixed(1);
            maxC = +(mid + 0.5).toFixed(1);
            minC = +(mid - 0.5).toFixed(1);
        }

        const halfSpread = 2.0 + t * 1.2;
        maxQ = enforceQuantiles(maxC, ensQ?.maxP10C, ensQ?.maxP25C, ensQ?.maxP75C, ensQ?.maxP90C, halfSpread);
        minQ = enforceQuantiles(minC, ensQ?.minP10C, ensQ?.minP25C, ensQ?.minP75C, ensQ?.minP90C, halfSpread + 0.3);

        const detPrecip = weightedMean(precipEntries);
        const ensPrecip = toNum(ensQ?.precipP50Mm);
        const blendedPrecip = detPrecip !== null && ensPrecip !== null ? wDet * detPrecip + (1 - wDet) * ensPrecip : detPrecip ?? ensPrecip;
        precipMm = blendedPrecip === null ? null : +Math.max(0, blendedPrecip).toFixed(2);
        precipP75Mm = precipMm === null ? toNum(ensQ?.precipP75Mm) : +(Math.max(precipMm, toNum(ensQ?.precipP75Mm) ?? precipMm * 1.5)).toFixed(1);
        windObj = windDaySamples.length ? blendWindVectors(windDaySamples) : ensembleWind(ensQ);
    } else {
        // Archive or Deterministic (0..9)
        maxC = roundOne(detMaxC ?? ensQ?.maxP50C);
        minC = roundOne(detMinC ?? ensQ?.minP50C);
        if (minC !== null && maxC !== null && minC > maxC) {
            const mid = +((maxC + minC) / 2).toFixed(1);
            maxC = +(mid + 0.5).toFixed(1);
            minC = +(mid - 0.5).toFixed(1);
        }

        // Keep quantiles consistent with multi-model spread or ensemble quantiles
        const modelMaxSorted = rawMaxVals.length >= 2 ? [...rawMaxVals].sort((a, b) => a - b) : [];
        const modelMinSorted = rawMinVals.length >= 2 ? [...rawMinVals].sort((a, b) => a - b) : [];
        const fallbackSpread = isArchive ? 0.2 : +(0.6 + Math.max(0, offsetFromToday) * 0.14).toFixed(1);
        maxQ = enforceQuantiles(
            maxC,
            ensQ?.maxP10C ?? (modelMaxSorted.length ? modelMaxSorted[0] : null),
            ensQ?.maxP25C ?? (modelMaxSorted.length ? quantileSorted(modelMaxSorted, 0.25) : null),
            ensQ?.maxP75C ?? (modelMaxSorted.length ? quantileSorted(modelMaxSorted, 0.75) : null),
            ensQ?.maxP90C ?? (modelMaxSorted.length ? modelMaxSorted[modelMaxSorted.length - 1] : null),
            fallbackSpread
        );
        minQ = enforceQuantiles(
            minC,
            ensQ?.minP10C ?? (modelMinSorted.length ? modelMinSorted[0] : null),
            ensQ?.minP25C ?? (modelMinSorted.length ? quantileSorted(modelMinSorted, 0.25) : null),
            ensQ?.minP75C ?? (modelMinSorted.length ? quantileSorted(modelMinSorted, 0.75) : null),
            ensQ?.minP90C ?? (modelMinSorted.length ? modelMinSorted[modelMinSorted.length - 1] : null),
            fallbackSpread
        );

        const hourSumPrecip = precipByHour.size === 24 ? completePrecipSum([...precipByHour.values()]) : null;
        const dailyPrecipMean = weightedMean(precipEntries);
        const dailyTotal = dailyPrecipMean ?? hourSumPrecip ?? toNum(ensQ?.precipP50Mm);
        precipMm = dailyTotal === null ? null : +Math.max(0, dailyTotal).toFixed(2);
        precipP75Mm = precipMm === null ? toNum(ensQ?.precipP75Mm) : +(Math.max(precipMm, toNum(ensQ?.precipP75Mm) ?? (isArchive ? precipMm : precipMm * 1.3))).toFixed(1);

        if (windDaySamples.length) {
            windObj = blendWindVectors(windDaySamples);
        } else if (realHours.some(h => Number.isFinite(h.windMs))) {
            // Hour slots keep a compass label, not degrees: speed blends, bearing stays unknown
            windObj = blendWindVectors(realHours.map((h) => ({ speedMs: h.windMs, gustMs: h.gustMs, dirDeg: null, weight: 1 })));
        } else {
            windObj = ensembleWind(ensQ);
        }
    }

    const dayMeanC = maxC === null || minC === null ? null : roundOne((maxC + minC) / 2);
    return { maxC, minC, maxQ, minQ, dayMeanC, windObj, precipMm, precipP75Mm };
}
