import { ABAN_COORDS, OM_MODELS, TEMP_QUANTILE_FIELDS, getAbanClimatology, missingForecastDay } from './station.js';
import { cToF, classifyPrecipPhase, detectBasinInversion, NO_DIRECTION, computeAstronomy } from './physics.js';
import { localHourStart, localParts, precipInterval } from './precipitation.js';
import { formatDateMeta } from './calendar.js';
import { clamp, toNum, roundOne, normCdf } from './model-math.js';
import { UNKNOWN_CONDITION, reportedWeather, isFreezingReport, stormPriority, chooseWeather, weatherLabel } from './weather.js';
import { getModelWeight } from './calibration.js';
import { blendHours } from './hourly.js';
import { blendDay } from './daily-blend.js';
import { avgArr, surfaceConditions } from './surface.js';

// Check provider values before interpolation, climate normals and gust estimates.
// A complete daily report or 24 actual hours can support a daily road assessment.
function coversRoadRisk({ modelId, dailyRec, hourlyMap }) {
    const fields = ['precipMm', 'windMs', 'gustMs'];
    const hasFields = (record, keys) => keys.every(key => Number.isFinite(record?.[key]));
    if (modelId !== 'met_no' && modelId !== 'google_wn3' && hasFields(dailyRec, ['maxC', 'minC', ...fields])) return true;
    return hourlyMap?.size === 24 && [...hourlyMap.values()].every(h => hasFields(h, ['tempC', ...fields]));
}

function emptyHour(hour) {
    return { hour, hourStr: String(hour).padStart(2, '0') + ':00', tempC: null,
        pressureStationMm: null, windDirShort: NO_DIRECTION.s, isSynthetic: true };
}

export function buildZoneDayRecord({
    isoDate,
    offsetFromToday,
    activeModelIds,
    mode,
    preferredOmModel,
    omModelsData,
    companionData,
    googleData,
    metNoData,
    ensQ,
    mos,
    rawArchiveDay = null
}) {
    const dateMeta = formatDateMeta(isoDate);
    const clim = getAbanClimatology(isoDate);
    const astronomy = computeAstronomy(isoDate, ABAN_COORDS.lat, ABAN_COORDS.lon, ABAN_COORDS.utcOffsetHours);

    let zone;
    if (offsetFromToday < 0) {
        zone = 'archive';
    } else if (offsetFromToday <= 9) {
        zone = 'deterministic';
    } else if (offsetFromToday <= 15) {
        zone = 'extended_ensemble';
    } else {
        zone = 'subseasonal';
    }

    const isArchive = zone === 'archive';
    const identity = {
        id: `day_${isoDate}`, idx: 0, isoDate, offsetFromToday, zone, isArchive,
        dayShort: dateMeta.dayShort, dateStr: dateMeta.dateStr,
        fullDateLabel: `${dateMeta.dayShort}, ${dateMeta.dateStr} ${dateMeta.year}${isArchive ? ' (Архив)' : offsetFromToday === 0 ? ' (Сегодня)' : ''}`,
        label: offsetFromToday === -1 ? 'Вчера (Архив)' : isArchive ? 'Архив' : offsetFromToday === 0 ? 'Сегодня' :
            offsetFromToday === 1 ? 'Завтра' : dateMeta.isWeekend ? `${dateMeta.dayShort} (Вых.)` : dateMeta.dayShort
    };
    const damping = isArchive ? 0 : Math.exp(-Math.max(0, offsetFromToday) / 4);

    // Collect model weights for this day
    const modelSourcesForDay = [];
    const modelBreakdown = {};

    const addModelSource = (modelId, dailyRec, hourlyMap) => {
        if (!dailyRec && (!hourlyMap || !hourlyMap.size)) return;
        let w = getModelWeight(modelId, Math.max(0, offsetFromToday), mos?.models);
        if (mode === 'open_meteo' && preferredOmModel && preferredOmModel !== 'multi' && preferredOmModel !== 'best_match') {
            if (modelId === preferredOmModel) w = 100;
        }
        modelSourcesForDay.push({ modelId, weight: w, dailyRec, hourlyMap });

        const hVals = hourlyMap ? [...hourlyMap.values()] : [];
        const hTemps = hVals.map((x) => x.tempC).filter((v) => v !== null);
        const hWinds = hVals.map((x) => x.windMs).filter((v) => v !== null);
        const hPrecs = hVals.map((x) => x.precipMm).filter((v) => v !== null);
        const isCalendarDaily = Boolean(dailyRec && dailyRec.intervalBasis !== '07-07');
        const hasFullDailyTemp = isCalendarDaily && (dailyRec.temperatureHours == null || dailyRec.temperatureHours === 24) &&
            (dailyRec.maxC !== null || dailyRec.minC !== null);
        const hasFullDailyWind = isCalendarDaily && (dailyRec.windHours == null || dailyRec.windHours === 24) &&
            (dailyRec.windStat == null || dailyRec.windStat === 'max') && toNum(dailyRec.windMaxMs ?? dailyRec.windMs) !== null;
        const precipMm = dailyRec?.precipMm != null
            ? +Number(dailyRec.precipMm).toFixed(2)
            : (hPrecs.length === 24 ? +hPrecs.reduce((a, b) => a + b, 0).toFixed(2) : null);
        const windMaxMs = hasFullDailyWind
            ? roundOne(dailyRec.windMaxMs ?? dailyRec.windMs)
            : (hWinds.length === 24 ? roundOne(Math.max(...hWinds)) : null);
        const windMeanMs = hWinds.length === 24 ? roundOne(hWinds.reduce((a, b) => a + b, 0) / 24) : null;

        if (hasFullDailyTemp || hTemps.length === 24) {
            const mMax = hasFullDailyTemp && dailyRec.maxC !== null
                ? roundOne(dailyRec.maxC)
                : (hTemps.length === 24 ? roundOne(Math.max(...hTemps)) : null);
            const mMin = hasFullDailyTemp && dailyRec.minC !== null
                ? roundOne(dailyRec.minC)
                : (hTemps.length === 24 ? roundOne(Math.min(...hTemps)) : null);
            modelBreakdown[modelId] = {
                intervalBasis: '00-24',
                temperatureHours: 24,
                maxC: mMax,
                minC: mMin,
                precipMm,
                precipComplete: precipMm !== null,
                windMs: windMaxMs,
                windMaxMs,
                windMeanMs,
                windHours: hasFullDailyWind ? 24 : hWinds.length,
                windStat: windMaxMs !== null ? 'max' : null,
                ...(dailyRec?.period07to07 ? { period07to07: dailyRec.period07to07 } : {})
            };
        } else if (dailyRec?.intervalBasis === '07-07' && dailyRec?.period07to07) {
            modelBreakdown[modelId] = {
                intervalBasis: '07-07',
                temperatureHours: hTemps.length,
                maxC: null,
                minC: null,
                precipMm,
                precipComplete: precipMm !== null,
                windMs: null,
                windMaxMs: null,
                windMeanMs: null,
                windHours: hWinds.length,
                windStat: null,
                period07to07: dailyRec.period07to07
            };
        } else if ((isCalendarDaily && (dailyRec.maxC !== null || dailyRec.minC !== null || precipMm !== null || toNum(dailyRec.windMaxMs ?? dailyRec.windMs) !== null)) || hTemps.length >= 6) {
            modelBreakdown[modelId] = {
                intervalBasis: '00-24',
                temperatureHours: isCalendarDaily && dailyRec.temperatureHours != null ? dailyRec.temperatureHours : hTemps.length,
                maxC: isCalendarDaily && dailyRec.maxC !== null ? roundOne(dailyRec.maxC) : (hTemps.length ? roundOne(Math.max(...hTemps)) : null),
                minC: isCalendarDaily && dailyRec.minC !== null ? roundOne(dailyRec.minC) : (hTemps.length ? roundOne(Math.min(...hTemps)) : null),
                precipMm,
                precipComplete: precipMm !== null,
                windMs: windMaxMs,
                windMaxMs,
                windMeanMs,
                windHours: hWinds.length,
                windStat: windMaxMs !== null ? 'max' : null
            };
        }
    };

    if (activeModelIds.includes('google_wn3') && googleData) {
        addModelSource('google_wn3', googleData.dailyByDate.get(isoDate), googleData.hourlyByDate.get(isoDate));
    }
    for (const omId of OM_MODELS) {
        if (activeModelIds.includes(omId) && omModelsData[omId]) {
            addModelSource(omId, omModelsData[omId].dailyByDate.get(isoDate), omModelsData[omId].hourlyByDate.get(isoDate));
        }
    }
    if (activeModelIds.includes('met_no') && metNoData) {
        addModelSource('met_no', metNoData.dailyByDate.get(isoDate), metNoData.hourlyByDate.get(isoDate));
    }

    if (!modelSourcesForDay.length && !ensQ && ![rawArchiveDay?.maxC, rawArchiveDay?.minC, rawArchiveDay?.weatherCode].some(v => toNum(v) !== null) && !rawArchiveDay?.hourlyRaw?.length) {
        return missingForecastDay(identity);
    }

    const compHours = companionData?.hourlyByDate?.get(isoDate) || null;
    const compDaily = companionData?.dailyByDate?.get(isoDate) || null;

    const { realHours, reportsByHour, precipByHour, hoursWithHumidity } = blendHours({
        modelSourcesForDay, rawArchiveDay, compHours, zone, astronomy, mos, damping
    });
    const { maxC, minC, maxQ, minQ, dayMeanC, windObj, windMaxMs, windMeanMs, windStat, precipMm, precipP75Mm, verification } = blendDay({
        modelSourcesForDay, rawArchiveDay, mos, damping, realHours, zone,
        ensQ, isArchive, offsetFromToday, clim, precipByHour
    });
    const { snowDepthCm, snowEstimated, soil0C, soil6C, soil18C, soil54C, soilEstimated, soilEstimatedByDepth,
        humidity, humidityEstimated, dewPointC, cloudCoverPct, pObj, uv } = surfaceConditions({
        compHours, compDaily, rawArchiveDay, googleData, isoDate, clim, astronomy,
        realHours, hoursWithHumidity, maxC, minC, dayMeanC, precipMm
    });

    const dayPhase = classifyPrecipPhase(maxC, humidity, precipMm > 0 ? precipMm : null, soil0C);
    const nightPhase = classifyPrecipPhase(minC, Math.min(98, humidity + 8), precipMm > 0 ? precipMm : null, soil0C);
    const meanPhase = classifyPrecipPhase(dayMeanC, humidity, precipMm, soil0C);

    let rainMm = 0;
    let snowMm = 0;
    if (realHours.length) {
        for (const hr of realHours) {
            if (hr.precipPhase === 'snow') snowMm += hr.precipMm;
            else if (hr.precipPhase === 'sleet') {
                snowMm += hr.precipMm * 0.5;
                rainMm += hr.precipMm * 0.5;
            } else if (hr.precipMm > 0) {
                rainMm += hr.precipMm;
            }
        }
        const sumH = rainMm + snowMm;
        if (sumH > 0 && precipMm > 0) {
            rainMm = +((rainMm / sumH) * precipMm).toFixed(1);
            snowMm = +(Math.max(0, precipMm - rainMm)).toFixed(1);
        } else {
            rainMm = meanPhase.phase === 'rain' || meanPhase.phase === 'freezing_rain' ? precipMm : 0;
            snowMm = meanPhase.phase === 'snow' || meanPhase.phase === 'sleet' ? precipMm : 0;
        }
    } else if (rawArchiveDay && toNum(rawArchiveDay.rainMm) !== null) {
        rainMm = +(Math.min(precipMm, toNum(rawArchiveDay.rainMm))).toFixed(1);
        snowMm = +(Math.max(0, precipMm - rainMm)).toFixed(1);
    } else {
        if (meanPhase.potentialPhase === 'snow') {
            snowMm = precipMm;
        } else if (meanPhase.potentialPhase === 'sleet') {
            snowMm = +(precipMm * 0.6).toFixed(1);
            rainMm = +(precipMm * 0.4).toFixed(1);
        } else {
            rainMm = precipMm;
        }
    }

    const reportedProb = (night) => {
        const probs = [...precipByHour].filter(([h, p]) => (h < 8 || h >= 20) === night && p.precipProb !== null);
        return probs.length ? Math.max(...probs.map(([, p]) => p.precipProb)) : null;
    };
    // A provider's following night can extend past midnight. Only a calendar-day maximum covers this date.
    const dailyPrecipProbability = toNum(compDaily?.precipProbMax);
    const precipDay = toNum(googleData?.dailyByDate?.get(isoDate)?.precipDay) ?? toNum(compDaily?.precipProbMax) ?? reportedProb(false);
    const precipNight = toNum(googleData?.dailyByDate?.get(isoDate)?.precipNight) ?? reportedProb(true);

    const gDaily = googleData?.dailyByDate?.get(isoDate);
    const weightedSources = [...modelSourcesForDay].sort((a, b) => b.weight - a.weight);
    const freezingReported = [gDaily?.dayWeather, gDaily?.nightWeather,
        reportedWeather(rawArchiveDay?.weatherCode, 'Архив'),
        ...weightedSources.map(m => reportedWeather(m.dailyRec?.weatherCode, m.modelId)),
        ...reportsByHour.values()].some(w => isFreezingReport(w) || w?.freezingReported);
    const dailyWeather = (night) => {
        const t = night ? minC : maxC;
        const google = night ? gDaily?.nightWeather : gDaily?.dayWeather;
        const dailyReports = [
            reportedWeather(rawArchiveDay?.weatherCode, 'Архив', t, night),
            ...weightedSources.map(m => reportedWeather(m.dailyRec?.weatherCode, m.modelId, t, night))
        ];
        const hourlyStorms = [...reportsByHour].filter(([h, w]) => (h < 8 || h >= 20) === night && (stormPriority(w) || isFreezingReport(w))).map(([, w]) => w);
        // Daily WMO is the worst condition in 24 hours. It has no night-time stamp.
        const eligibleDaily = night ? dailyReports.filter(w => !stormPriority(w)) : dailyReports;
        const reported = chooseWeather([google, ...hourlyStorms, ...eligibleDaily]);
        if (reported && (stormPriority(reported) || isFreezingReport(reported)) && dailyReports.includes(reported)) {
            return { ...reported, dailyOnly: true };
        }
        if (reported) return reported;
        if (night && dailyReports.some(stormPriority)) return UNKNOWN_CONDITION;
        // The appropriate shift may extend into tomorrow. Infer from its total after dates are joined.
        return { ...UNKNOWN_CONDITION, estimateFromPeriod: true };
    };
    const wDay = dailyWeather(false);
    const wNight = dailyWeather(true);

    const realByHour = new Map(realHours.map(h => [h.hour, h]));
    const hours = rawArchiveDay && !rawArchiveDay.hourlyRaw?.length ? [] :
        Array.from({ length: 24 }, (_, h) => realByHour.get(h) ?? emptyHour(h));

    for (const slot of hours) {
        if (slot.isSynthetic) {
            const reading = precipByHour.get(slot.hour);
            slot.precipMm = reading?.precipMm ?? null;
            slot.precipProb = reading?.precipProb ?? null;
            slot.precipPhase = slot.precipMm === null || slot.tempC == null ? null : classifyPrecipPhase(slot.tempC, slot.humidity, slot.precipMm, slot.soil0C).phase;
        }
        slot.precipInterval = precipInterval(localHourStart(isoDate, slot.hour), 1, slot.precipMm);
        const reported = reportsByHour.get(slot.hour);
        if (slot.isSynthetic && reported) {
            slot.weather = reported;
            slot.iconType = reported.icon;
        }
        if (reported?.freezingReported || isFreezingReport(reported)) {
            slot.estimatedPrecipPhase = slot.precipPhase;
            slot.precipPhase = 'freezing_rain';
        }
    }
    const nightHours = hours.filter((h) => h.hour >= 20 || h.hour <= 7);
    const nightCloud = nightHours.length ? avgArr(nightHours.map((h) => h.cloudCoverPct)) : cloudCoverPct;
    const nightWind = nightHours.length ? avgArr(nightHours.map((h) => h.windMs)) : windObj.windMs;
    const inversion = detectBasinInversion({
        nightMinC: minC,
        cloudCoverPct: nightCloud ?? cloudCoverPct,
        nightWindMs: nightWind ?? windObj.windMs,
        snowDepthCm
    });

    const minSigma = Math.max(0.8, (minQ.p90 - minQ.p10) / 2.56);
    const probFrostBelowMinus20 = minC === null ? null :
        toNum(ensQ?.probBelowMinus20) ?? Math.round(clamp(normCdf((-20 - minC) / minSigma) * 100, 0, 100));
    const probSnowOver5mm = precipMm === null || dayMeanC === null ? null :
        meanPhase.potentialPhase === 'rain' && maxC > 3
            ? 0
            : (toNum(ensQ?.probPrecipOver5) ?? Math.round(clamp(snowMm >= 5 ? 75 : snowMm * 12, 0, 100)));

    // The blended point forecast can fall outside the members' interval. Keep the
    // reported percentiles intact; the calculated spread is a separate estimate.
    const hasMembers = ensQ && (ensQ.temperatureMemberCount ?? ensQ.memberCount ?? Infinity) >= 2 &&
        TEMP_QUANTILE_FIELDS.every(key => Number.isFinite(ensQ[key]));
    const temperatureRange = hasMembers
        ? { kind: 'ensemble', sources: Array.isArray(ensQ.sources) ? ensQ.sources : [] }
        : { kind: 'estimate' };

    return {
        ...identity,
        hasForecast: true,
        precipTimeBasis: 'interval-start',
        precipBlocks: [...(metNoData?.precipBlocks || []), ...(googleData?.precipBlocks || [])]
            .filter(b => localParts(b.startMs).isoDate === isoDate),
        confidencePct: null,
        temperatureRange,
        dayCond: weatherLabel(wDay),
        dayConditionIsDaily: Boolean(wDay.dailyOnly),
        dayCondEn: wDay.en,
        nightCond: inversion.active && minC < 0 ? `${weatherLabel(wNight)} (выхолаживание)` : weatherLabel(wNight),
        nightCondEn: wNight.en,
        iconType: wDay.icon,
        nightIconType: wNight.icon,
        maxC,
        maxF: cToF(maxC),
        minC,
        minF: cToF(minC),
        maxP10C: hasMembers ? ensQ.maxP10C : maxQ.p10,
        maxP25C: hasMembers ? ensQ.maxP25C : maxQ.p25,
        maxP75C: hasMembers ? ensQ.maxP75C : maxQ.p75,
        maxP90C: hasMembers ? ensQ.maxP90C : maxQ.p90,
        minP10C: hasMembers ? ensQ.minP10C : minQ.p10,
        minP25C: hasMembers ? ensQ.minP25C : minQ.p25,
        minP75C: hasMembers ? ensQ.minP75C : minQ.p75,
        minP90C: hasMembers ? ensQ.minP90C : minQ.p90,
        climMaxC: clim.climMaxC,
        climMinC: clim.climMinC,
        climAnomalyC: dayMeanC === null ? null : roundOne(dayMeanC - clim.climMeanC),
        humidity,
        uv,
        dailyPrecipProbability,
        precipDay,
        precipNight,
        precipDayType: dayPhase.potentialShortRu,
        precipNightType: nightPhase.potentialShortRu,
        precipMm,
        precipP75Mm,
        precipMemberCount: ensQ?.precipMemberCount ?? null,
        precipProb5mm: ensQ?.precipMemberCount >= 2 ? ensQ.probPrecipOver5 ?? null : null,
        precipWindows: ensQ?.precipWindows ?? null,
        rainMm: dayMeanC === null ? toNum(rawArchiveDay?.rainMm) : rainMm,
        snowMm: dayMeanC === null ? null : snowMm,
        snowDepthCm: snowDepthCm == null ? null : +Number(snowDepthCm).toFixed(1),
        precipPhase: precipMm === null || dayMeanC === null ? null : meanPhase.phase,
        windMs: windObj.windMs,
        windMaxMs,
        windMeanMs,
        windStat,
        windMph: windObj.windMph,
        gustMs: windObj.gustMs,
        gustMph: windObj.gustMph,
        windDirShort: windObj.windDirShort,
        windDirFull: windObj.windDirFull,
        windDeg: windObj.windDeg,
        soil0C: roundOne(soil0C),
        soil6C: roundOne(soil6C),
        soil18C: roundOne(soil18C),
        soil54C: roundOne(soil54C),
        soilTempC: roundOne(soil0C),
        dewPointC: roundOne(dewPointC),
        cloudCoverPct,
        pressureStationHpa: pObj.stationHpa,
        pressureStationMm: pObj.stationMm,
        pressureMslHpa: pObj.mslHpa,
        pressureMslMm: pObj.mslMm,
        deltaP24hMm: 0,
        astronomy,
        inversion,
        nextNightMinC: minC,
        nextNightMinF: cToF(minC),
        nextNightMaxC: dayMeanC,
        nextNightMaxF: cToF(dayMeanC),
        nextNightPrecipProb: precipNight,
        nextNightPrecipMm: null,
        nextNightPrecipType: nightPhase.potentialShortRu,
        nextNightWindMs: windObj.windMs,
        nextNightGustMs: windObj.gustMs,
        nextNightWindDirShort: windObj.windDirShort,
        nextNightCond: weatherLabel(wNight),
        nightPeriodWeather: gDaily?.nightWeather || null,
        nextNightIconType: wNight.icon,
        probFrostBelowMinus20,
        probSnowOver5mm,
        period07to07: gDaily?.period07to07 || null,
        verification: { ...verification, startMs: localHourStart(isoDate, 0), endMs: localHourStart(isoDate, 24) },
        dataQuality: {
            freezingReported,
            estimateDayCondition: Boolean(wDay.estimateFromPeriod),
            estimateNightCondition: Boolean(wNight.estimateFromPeriod),
            roadRiskInputsAvailable: zone !== 'subseasonal' && (modelSourcesForDay.some(coversRoadRisk) || rawArchiveDay?.roadRiskInputsAvailable === true),
            soilEstimated, soilEstimatedByDepth,
            snowEstimated,
            humidityEstimated,
            hasPressure: pObj.stationMm !== null,
            hasWindDirection: windObj.windDeg !== null,
            ensembleBacked: Boolean(ensQ)
        },
        modelBreakdown,
        hours
    };
}
