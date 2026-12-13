import { MODEL_META } from './station.js';
import { cToF, msToMph, blendWindVectors, computeWetBulbC, classifyPrecipPhase, computeApparentTempC, NO_DIRECTION } from './physics.js';
import { hourRangeLabel, weatherTimeMs } from './precipitation.js';
import { addDaysIso, formatAbanTimestamp } from './calendar.js';
import { clamp, toNum, resolvePressure, roundOne, diffOrNull, weightedMean } from './model-math.js';
import { UNKNOWN_CONDITION, googleCondToMeta, reportedWeather, chooseWeather, weatherLabel } from './weather.js';
import { parseGoogleSpeedMs } from './google-weather.js';

export function currentConditions({ days, todayIso, currentHour, receivedAtIso, rawBundle, mode, googleData, mos }) {
    const todayIdx = days.findIndex((d) => d.isoDate === todayIso);
    const todayDay = days[todayIdx] || null;
    const tomorrowDay = days.find(d => d.isoDate === addDaysIso(todayIso, 1));
    const yesterdayDay = days.find(d => d.isoDate === addDaysIso(todayIso, -1));
    const todaySlot = todayDay?.hours?.find(h => h.hour === currentHour) || null;

    // ------------------------------------------------------------------------
    // Air Quality
    // ------------------------------------------------------------------------
    const aqCur = rawBundle.airQuality?.current;
    let airQuality;
    if (aqCur && (toNum(aqCur.pm2_5) !== null || toNum(aqCur.european_aqi) !== null)) {
        const pm25 = roundOne(aqCur.pm2_5);
        const pm10 = roundOne(aqCur.pm10);
        const co = roundOne(aqCur.carbon_monoxide);
        const aqi = toNum(aqCur.european_aqi) === null ? null : Math.round(aqCur.european_aqi);
        let statusRu = aqi === null ? 'Индекс не указан' : 'Отличный';
        let smogRisk = aqi === null ? 'unknown' : 'low';
        if (aqi > 80 || pm25 >= 50) {
            statusRu = 'Плохой (смог)';
            smogRisk = 'high';
        } else if (aqi > 60 || pm25 >= 25 || (todayDay?.inversion?.active && pm25 >= 18)) {
            statusRu = 'Повышенный (дымка)';
            smogRisk = 'moderate';
        } else if (aqi > 40) {
            statusRu = 'Умеренный';
        } else if (aqi > 20) {
            statusRu = 'Хороший';
        }
        airQuality = { pm25, pm10, co, aqi, statusRu, smogRisk };
    } else {
        airQuality = { pm25: null, pm10: null, co: null, aqi: null, statusRu: 'Нет данных AQ', smogRisk: 'unknown' };
    }

    // ------------------------------------------------------------------------
    // Current Conditions
    // ------------------------------------------------------------------------
    const gCur = mode !== 'open_meteo' ? googleData.current : null;
    const omCur = mode !== 'google_wn3' ? rawBundle.openMeteoMulti?.current : null;
    const compCur = rawBundle.openMeteoCompanion?.current;
    const curTempEntries = [];
    const curWindSamples = [];
    const curHumEntries = [];
    const curMslEntries = [];
    const curSurfEntries = [];

    if (gCur && toNum(gCur.temperature?.degrees) !== null) {
        const gw = MODEL_META.google_wn3.weights.short48h * (mos?.models?.google_wn3?.weightMultiplier ?? 1);
        curTempEntries.push({ value: toNum(gCur.temperature.degrees), weight: gw });
        if (toNum(gCur.relativeHumidity) !== null) curHumEntries.push({ value: toNum(gCur.relativeHumidity), weight: gw });
        if (toNum(gCur.airPressure?.meanSeaLevelMillibars) !== null) curMslEntries.push({ value: toNum(gCur.airPressure.meanSeaLevelMillibars), weight: gw });
        const gWs = parseGoogleSpeedMs(gCur.wind?.speed);
        if (gWs !== null) {
            curWindSamples.push({
                speedMs: gWs,
                gustMs: parseGoogleSpeedMs(gCur.wind?.gust),
                dirDeg: toNum(gCur.wind?.direction?.degrees),
                weight: gw
            });
        }
    }
    if (omCur && toNum(omCur.temperature_2m) !== null) {
        curTempEntries.push({ value: toNum(omCur.temperature_2m), weight: 0.45 });
        if (toNum(omCur.relative_humidity_2m) !== null) curHumEntries.push({ value: toNum(omCur.relative_humidity_2m), weight: 0.45 });
        if (toNum(omCur.pressure_msl) !== null) curMslEntries.push({ value: toNum(omCur.pressure_msl), weight: 0.45 });
        if (toNum(omCur.surface_pressure) !== null) curSurfEntries.push({ value: toNum(omCur.surface_pressure), weight: 0.45 });
        if (toNum(omCur.wind_speed_10m) !== null) {
            curWindSamples.push({
                speedMs: toNum(omCur.wind_speed_10m),
                gustMs: toNum(omCur.wind_gusts_10m),
                dirDeg: toNum(omCur.wind_direction_10m),
                weight: 0.45
            });
        }
    }
    if (compCur && toNum(compCur.surface_pressure) !== null && !curSurfEntries.length) {
        curSurfEntries.push({ value: toNum(compCur.surface_pressure), weight: 0.4 });
    }
    if (!curTempEntries.length && Number.isFinite(todaySlot?.tempC)) {
        curTempEntries.push({ value: todaySlot.tempC, weight: 1 });
        curHumEntries.push({ value: todaySlot.humidity, weight: 1 });
        curWindSamples.push({ speedMs: todaySlot.windMs, gustMs: todaySlot.gustMs, dirDeg: todaySlot?.windDeg ?? null, weight: 1 });
    }

    const curTempC = roundOne(weightedMean(curTempEntries) ?? todaySlot?.tempC);
    const curWind = curWindSamples.length ? blendWindVectors(curWindSamples) : {
        windMs: todaySlot?.windMs ?? null, windMph: todaySlot?.windMph ?? null,
        gustMs: todaySlot?.gustMs ?? null, gustMph: msToMph(todaySlot?.gustMs ?? null),
        windDeg: todaySlot?.windDeg ?? null, windDirShort: todaySlot?.windDirShort ?? NO_DIRECTION.s
    };
    const curHumidity = Math.round(clamp(weightedMean(curHumEntries) ?? todaySlot?.humidity ?? 70, 10, 100));
    const curWetBulbC = computeWetBulbC(curTempC, curHumidity);
    const curFeelsC = computeApparentTempC(curTempC, curWind.windMs, curHumidity);
    const curDewPointC = roundOne(todaySlot?.dewPointC ?? (curTempC === null ? null : curTempC - (100 - curHumidity) / 5));
    const curSoil0C = roundOne(todaySlot?.soil0C ?? todayDay?.soil0C);
    // Current observations can cover different intervals. Keep one source and its label together.
    let curPrecipMm = todaySlot?.precipMm ?? null;
    let curPrecipProb = todaySlot?.precipProb ?? null;
    let precipPeriodLabel = `Осадки ${hourRangeLabel(currentHour)}`;
    if (toNum(gCur?.precipitation?.qpf?.quantity) !== null) {
        curPrecipMm = toNum(gCur.precipitation.qpf.quantity);
        curPrecipProb = toNum(gCur.precipitation.probability?.percent);
        precipPeriodLabel = 'Осадки за последний час';
    } else if (toNum(omCur?.precipitation) !== null && toNum(omCur.interval) > 0) {
        curPrecipMm = toNum(omCur.precipitation);
        curPrecipProb = null;
        precipPeriodLabel = `Осадки за последние ${omCur.interval / 60} мин`;
    }
    const curPhaseObj = classifyPrecipPhase(curTempC, curHumidity, curPrecipMm, curSoil0C);
    const curPress = resolvePressure(
        weightedMean(curSurfEntries) ?? todaySlot?.pressureStationHpa,
        weightedMean(curMslEntries) ?? todaySlot?.pressureMslHpa,
        curTempC
    );

    // Pressure tendencies (3h & 24h): null when the reference hour is missing — never "0 mm"
    let p3hAgoMm = null;
    if (todayDay?.hours?.length) {
        if (currentHour >= 3) {
            p3hAgoMm = todayDay.hours[currentHour - 3]?.pressureStationMm ?? null;
        } else if (yesterdayDay?.hours?.length) {
            p3hAgoMm = yesterdayDay.hours[24 + currentHour - 3]?.pressureStationMm ?? null;
        }
    }
    const p24hAgoMm = yesterdayDay?.hours?.[currentHour]?.pressureStationMm ?? yesterdayDay?.pressureStationMm ?? null;

    const isCurNight = todayDay?.astronomy ? (currentHour < todayDay.astronomy.sunriseHour || currentHour > todayDay.astronomy.sunsetHour) : false;
    const curMeta = chooseWeather([
        gCur?.weatherCondition ? { ...googleCondToMeta(gCur.weatherCondition, curTempC, isCurNight), source: 'google_wn3' } : null,
        reportedWeather(omCur?.weather_code, 'Open-Meteo', curTempC, isCurNight),
        todayDay?.isoDate === todayIso && todaySlot?.hour === currentHour ? todaySlot.weather : null
    ]) || UNKNOWN_CONDITION;

    // A provider may still return yesterday's observation after local midnight.
    // Label the oldest contributing reading; keep the retrieval time on the dataset.
    const readingTimes = [
        toNum(omCur?.temperature_2m) !== null ? weatherTimeMs(omCur.time) : NaN,
        toNum(gCur?.temperature?.degrees) !== null ? weatherTimeMs(gCur.currentTime) : NaN
    ].filter(Number.isFinite);
    const estimateAtIso = readingTimes.length ? new Date(Math.min(...readingTimes)).toISOString() : receivedAtIso;
    const current = {
        estimateAtIso,
        hasMeasurements: readingTimes.length > 0,
        origin: readingTimes.length ? 'observation' : curTempEntries.length ? 'hourly' : 'missing',
        tempC: curTempC,
        tempF: cToF(curTempC),
        feelsC: curFeelsC,
        feelsF: cToF(curFeelsC),
        wetBulbC: curWetBulbC,
        condRu: weatherLabel(curMeta),
        iconType: curMeta.icon,
        windMs: curWind.windMs,
        windMph: curWind.windMph,
        gustMs: curWind.gustMs,
        gustReported: Number.isFinite(curWind.gustMs),
        gustMph: curWind.gustMph,
        windDeg: curWind.windDeg,
        windDirShort: curWind.windDirShort,
        precipPeriodLabel,
        precipProb: curPrecipProb,
        precipMm: curPrecipMm,
        precipPhase: curPrecipMm === null ? null : curPhaseObj.phase,
        snowDepthCm: toNum(todayDay?.snowDepthCm),
        snowEstimated: Boolean(todayDay?.dataQuality?.snowEstimated),
        soilEstimated: Boolean(todayDay?.dataQuality?.soilEstimated || todaySlot?.soilEstimated),
        soilEstimatedByDepth: { ...todayDay?.dataQuality?.soilEstimatedByDepth,
            soil0C: todaySlot?.soilEstimated ?? todayDay?.dataQuality?.soilEstimatedByDepth?.soil0C },
        humidity: curHumidity,
        humidityEstimated: ![omCur?.relative_humidity_2m,gCur?.relativeHumidity].some(v=>toNum(v)!==null) &&
            (todaySlot?.humidityEstimated || todaySlot?.humidity == null),
        dewPointC: curDewPointC,
        cloudEstimated: toNum(gCur?.cloudCover) === null && (todaySlot?.cloudEstimated || todaySlot?.cloudCoverPct == null),
        cloudCoverPct: Math.round(toNum(gCur?.cloudCover) ?? todaySlot?.cloudCoverPct ?? todayDay?.cloudCoverPct ?? 40),
        soil0C: curSoil0C,
        soil6C: todayDay?.soil6C ?? curSoil0C,
        soil18C: todayDay?.soil18C ?? curSoil0C,
        soil54C: todayDay?.soil54C ?? curSoil0C,
        pressureStationHpa: curPress.stationHpa,
        pressureStationMm: curPress.stationMm,
        pressureMslHpa: curPress.mslHpa,
        pressureMslMm: curPress.mslMm,
        deltaMslP3hMm: diffOrNull(curPress.mslMm, (currentHour >= 3 ? todayDay : yesterdayDay)?.hours?.[(currentHour+21)%24]?.pressureMslMm),
        deltaMslP24hMm: diffOrNull(curPress.mslMm, yesterdayDay?.hours?.[currentHour]?.pressureMslMm),
        deltaP3hMm: diffOrNull(curPress.stationMm, p3hAgoMm),
        deltaP24hMm: diffOrNull(curPress.stationMm, p24hAgoMm),
        uv: Math.round(toNum(gCur?.uvIndex) ?? todayDay?.uv ?? 0),
        obsTimeLabel: `п. Абан • ${formatAbanTimestamp(estimateAtIso).label}`
    };

    // ------------------------------------------------------------------------
    // Dynamic Control Milestone (+3h & nearest 08:00 / 20:00 shift)
    // ------------------------------------------------------------------------
    let targetHour;
    let targetDay = todayDay;
    let targetSuffix = '';
    if (currentHour < 8) {
        targetHour = 8;
    } else if (currentHour < 20) {
        targetHour = 20;
    } else {
        targetHour = 8;
        targetDay = tomorrowDay;
        targetSuffix = ' (завтра)';
    }
    const shiftSlot = targetDay?.hours?.[targetHour];
    const h3Raw = currentHour + 3;
    const h3Hour = h3Raw % 24;
    const h3Day = h3Raw >= 24 ? tomorrowDay : todayDay;
    const h3Slot = h3Day?.hours?.[h3Hour];

    const shiftDate = currentHour >= 20 ? addDaysIso(todayIso, 1) : todayIso;
    const shiftMeta = (targetDay?.isoDate === shiftDate && targetDay.hours?.[targetHour]?.weather) || UNKNOWN_CONDITION;

    const controlPoint = {
        targetLabel: `Смена ${String(targetHour).padStart(2, '0')}:00${targetSuffix}`,
        tempC: shiftSlot?.tempC ?? null,
        tempF: shiftSlot ? cToF(shiftSlot.tempC) : null,
        feelsC: shiftSlot?.feelsC ?? null,
        condRu: shiftSlot ? weatherLabel(shiftMeta) : 'Нет прогноза',
        badgeRu: shiftMeta === UNKNOWN_CONDITION ? 'Нет данных' : shiftMeta.ru.split(' ')[0],
        iconType: shiftMeta.icon,
        precipProb: shiftSlot?.precipProb ?? null,
        windMs: shiftSlot?.windMs ?? null,
        windMph: shiftSlot?.windMph ?? null,
        windDirShort: shiftSlot?.windDirShort ?? null,
        soil0C: shiftSlot?.soil0C ?? null, soilEstimated: Boolean(shiftSlot?.soilEstimated),
        next3hLabel: `Через 3 ч (${String(h3Hour).padStart(2, '0')}:00)`,
        next3hTempC: h3Slot?.tempC ?? null
    };
    return { airQuality, current, controlPoint };
}
