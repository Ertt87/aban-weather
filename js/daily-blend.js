import { blendWindVectors, msToMph } from './physics.js';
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
    const windMaxSamples = [];
    const rawMaxVals = [];
    const rawMinVals = [];

    for (const ms of modelSourcesForDay) {
        const d = ms.dailyRec;
        const mosM = mos?.models?.[ms.modelId];
        const dayBias = mosM && mosM.samples >= 12 ? mosM.dayBiasC : 0;
        const nightBias = mosM && mosM.samples >= 12 ? mosM.nightBiasC : 0;
        const calendarDaily = Boolean(d && d.intervalBasis !== '07-07');

        let mMax = calendarDaily && (d.temperatureHours == null || d.temperatureHours === 24) ? (d.maxC ?? null) : null;
        let mMin = calendarDaily && (d.temperatureHours == null || d.temperatureHours === 24) ? (d.minC ?? null) : null;
        if ((mMax === null || mMin === null) && ms.hourlyMap?.size === 24) {
            const ts = [...ms.hourlyMap.values()].map((x) => x.tempC).filter((v) => v !== null);
            if (ts.length === 24) {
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
        const dWindMax = calendarDaily && (d.windHours == null || d.windHours === 24) &&
            (d.windStat == null || d.windStat === 'max')
            ? toNum(d.windMaxMs ?? d.windMs)
            : null;
        if (dWindMax !== null) {
            windMaxSamples.push({
                speedMs: dWindMax,
                gustMs: toNum(d.gustMs),
                dirDeg: d.windDeg ?? null,
                weight: ms.weight
            });
        } else if (ms.hourlyMap?.size === 24) {
            const hWinds = [...ms.hourlyMap.values()].map((x) => toNum(x.windMs)).filter((v) => v !== null);
            if (hWinds.length === 24) {
                const hGusts = [...ms.hourlyMap.values()].map((x) => toNum(x.gustMs)).filter((v) => v !== null);
                const hVec = blendWindVectors([...ms.hourlyMap.values()].map((x) => ({
                    speedMs: x.windMs, gustMs: x.gustMs, dirDeg: x.windDeg ?? null, weight: 1
                })));
                windMaxSamples.push({
                    speedMs: Math.max(...hWinds),
                    gustMs: hGusts.length === 24 ? Math.max(...hGusts) : null,
                    dirDeg: hVec.windDeg,
                    weight: ms.weight
                });
            }
        }
    }

    if (rawArchiveDay) {
        if (toNum(rawArchiveDay.maxC) !== null) maxEntries.push({ value: toNum(rawArchiveDay.maxC), weight: 1.0 });
        if (toNum(rawArchiveDay.minC) !== null) minEntries.push({ value: toNum(rawArchiveDay.minC), weight: 1.0 });
        if (toNum(rawArchiveDay.precipMm) !== null) precipEntries.push({ value: toNum(rawArchiveDay.precipMm), weight: 1.0 });
        if (toNum(rawArchiveDay.windMs) !== null) {
            windMaxSamples.push({
                speedMs: toNum(rawArchiveDay.windMs),
                gustMs: toNum(rawArchiveDay.gustMs),
                dirDeg: toNum(rawArchiveDay.windDeg),
                weight: 1.0
            });
        } else if (Array.isArray(rawArchiveDay.hourlyRaw) && rawArchiveDay.hourlyRaw.length === 24) {
            const aWinds = rawArchiveDay.hourlyRaw.map((x) => toNum(x?.windMs)).filter((v) => v !== null);
            if (aWinds.length === 24) {
                const aGusts = rawArchiveDay.hourlyRaw.map((x) => toNum(x?.gustMs)).filter((v) => v !== null);
                const aVec = blendWindVectors(rawArchiveDay.hourlyRaw.map((x) => ({
                    speedMs: x.windMs, gustMs: x.gustMs, dirDeg: toNum(x.windDeg), weight: 1
                })));
                windMaxSamples.push({
                    speedMs: Math.max(...aWinds),
                    gustMs: aGusts.length === 24 ? Math.max(...aGusts) : null,
                    dirDeg: aVec.windDeg,
                    weight: 1.0
                });
            }
        }
    }

    const fullRealTemps = realHours.length === 24 && realHours.every((h) => !h.isSynthetic && Number.isFinite(h.tempC));
    let detMaxC = weightedTrimmedMean(maxEntries);
    let detMinC = weightedTrimmedMean(minEntries);
    if (detMaxC === null && fullRealTemps) {
        detMaxC = Math.max(...realHours.map((h) => h.tempC));
    }
    if (detMinC === null && fullRealTemps) {
        detMinC = Math.min(...realHours.map((h) => h.tempC));
    }

    let maxC;
    let minC;
    let maxQ;
    let minQ;
    let precipMm;
    // A multiplier of the point forecast is not an ensemble percentile.
    const precipP75Mm = ensQ?.precipMemberCount === 1 ? null : toNum(ensQ?.precipP75Mm);
    const fullRealWinds = realHours.length === 24 && realHours.every((h) => !h.isSynthetic && Number.isFinite(h.windMs));
    const windMeanMs = fullRealWinds
        ? +(realHours.reduce((s, h) => s + h.windMs, 0) / 24).toFixed(1)
        : null;
    let windObj;
    let windMaxMs = null;
    let windStat = null;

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
        if (windMaxSamples.length) {
            windObj = blendWindVectors(windMaxSamples);
            windMaxMs = windObj.windMs;
            windStat = windMaxMs !== null ? 'max' : null;
        } else {
            windObj = ensembleWind(ensQ);
            const ensIsDailyMax = Boolean(ensQ && (ensQ.windStat === 'max' || (ensQ.windStat === undefined && toNum(ensQ.windP50Ms) !== null)));
            windMaxMs = ensIsDailyMax ? windObj.windMs : null;
            windStat = windMaxMs !== null ? 'max' : null;
        }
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
        if (windMaxSamples.length) {
            windObj = blendWindVectors(windMaxSamples);
            windMaxMs = windObj.windMs;
            windStat = windMaxMs !== null ? 'max' : null;
        } else {
            windObj = ensembleWind(ensQ);
            const ensIsDailyMax = Boolean(ensQ && (ensQ.windStat === 'max' || (ensQ.windStat === undefined && toNum(ensQ.windP50Ms) !== null)));
            windMaxMs = ensIsDailyMax ? windObj.windMs : null;
            windStat = windMaxMs !== null ? 'max' : null;
        }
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

        if (windMaxSamples.length) {
            windObj = blendWindVectors(windMaxSamples);
            windMaxMs = windObj.windMs;
            windStat = windMaxMs !== null ? 'max' : null;
        } else if (fullRealWinds) {
            // Hour slots keep a compass label, not degrees: daily windMs is the 24h maximum, windMeanMs the 24h mean
            const meanVec = blendWindVectors(realHours.map((h) => ({ speedMs: h.windMs, gustMs: h.gustMs, dirDeg: h.windDeg ?? null, weight: 1 })));
            windMaxMs = +Math.max(...realHours.map((h) => h.windMs)).toFixed(1);
            const maxGust = realHours.every((h) => Number.isFinite(h.gustMs))
                ? +Math.max(...realHours.map((h) => h.gustMs)).toFixed(1)
                : meanVec.gustMs;
            windObj = { ...meanVec, windMs: windMaxMs, windMph: msToMph(windMaxMs), gustMs: maxGust, gustMph: msToMph(maxGust) };
            windStat = 'max';
        } else {
            windObj = ensembleWind(ensQ);
            const ensIsDailyMax = Boolean(ensQ && (ensQ.windStat === 'max' || (ensQ.windStat === undefined && toNum(ensQ.windP50Ms) !== null)));
            windMaxMs = ensIsDailyMax ? windObj.windMs : null;
            windStat = windMaxMs !== null ? 'max' : null;
        }
    }

    const hourSumPrecip = precipByHour.size === 24 ? completePrecipSum([...precipByHour.values()]) : null;
    const archiveMax = toNum(rawArchiveDay?.maxC) !== null;
    const archiveMin = toNum(rawArchiveDay?.minC) !== null;
    const archivePrecip = toNum(rawArchiveDay?.precipMm) !== null;
    const ensFullTemp = Boolean(ensQ && ensQ.dailyBasis !== 'six_hourly');
    const verification = {
        basis: '00-24',
        maxC: maxC !== null && (maxEntries.length > 0 || archiveMax || fullRealTemps || (ensFullTemp && toNum(ensQ?.maxP50C) !== null)),
        minC: minC !== null && (minEntries.length > 0 || archiveMin || fullRealTemps || (ensFullTemp && toNum(ensQ?.minP50C) !== null)),
        precipMm: precipMm !== null && (precipEntries.length > 0 || archivePrecip || hourSumPrecip !== null || toNum(ensQ?.precipP50Mm) !== null),
        windMs: windMaxMs !== null && windStat === 'max',
        windMeanMs: windMeanMs !== null
    };

    const dayMeanC = maxC === null || minC === null ? null : roundOne((maxC + minC) / 2);
    return { maxC, minC, maxQ, minQ, dayMeanC, windObj, windMaxMs, windMeanMs, windStat, precipMm, precipP75Mm, verification };
}
