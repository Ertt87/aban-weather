import { cToF, blendWindVectors, computeWetBulbC, classifyPrecipPhase, computeApparentTempC } from './physics.js';
import { clamp, toNum, resolvePressure, weightedMean, weightedTrimmedMean } from './model-math.js';
import { wmoCodeToWeather, reportedWeather, chooseWeather, isFreezingReport } from './weather.js';

export function blendHours({ modelSourcesForDay, rawArchiveDay, compHours, zone, astronomy, mos, damping }) {
    const realHours = [];
    const reportsByHour = new Map();
    const precipByHour = new Map();
    let hoursWithHumidity = 0;
    const hasAnyHourly = modelSourcesForDay.some((m) => m.hourlyMap?.size) || rawArchiveDay?.hourlyRaw?.length;

    if ((hasAnyHourly || compHours?.size) && zone !== 'subseasonal') {
        const archiveHourLookup = new Map();
        if (Array.isArray(rawArchiveDay?.hourlyRaw)) {
            for (const hr of rawArchiveDay.hourlyRaw) {
                const hIdx = toNum(hr?.hour);
                if (hIdx !== null) archiveHourLookup.set(clamp(Math.round(hIdx), 0, 23), hr);
            }
        }

        for (let h = 0; h < 24; h++) {
            const isDayHour = h >= 8 && h < 20;
            const tempEntries = [];
            const humEntries = [];
            const dewEntries = [];
            const precipEntries = [];
            const probEntries = [];
            const cloudEntries = [];
            const windSamples = [];
            const pMslEntries = [];
            const pSurfEntries = [];
            const soilEntries = [];
            const weatherReports = [];
            const isNightHour = h < astronomy.sunriseHour || h > astronomy.sunsetHour;

            for (const ms of modelSourcesForDay) {
                const hr = ms.hourlyMap?.get(h);
                if (!hr) continue;
                const mosM = mos?.models?.[ms.modelId];
                const bias = mosM && mosM.samples >= 12 ? (isDayHour ? mosM.dayBiasC : mosM.nightBiasC) : 0;
                if (hr.tempC !== null) {
                    tempEntries.push({ value: hr.tempC - bias * damping, weight: ms.weight });
                }
                if (hr.humidity !== null) humEntries.push({ value: hr.humidity, weight: ms.weight });
                if (hr.dewPointC !== null) dewEntries.push({ value: hr.dewPointC, weight: ms.weight });
                if (hr.precipMm !== null) precipEntries.push({ value: hr.precipMm, weight: ms.weight });
                if (hr.precipProb !== null) probEntries.push({ value: hr.precipProb, weight: ms.weight });
                if (hr.cloudCoverPct !== null) cloudEntries.push({ value: hr.cloudCoverPct, weight: ms.weight });
                if (hr.pressureMslHpa !== null) pMslEntries.push({ value: hr.pressureMslHpa, weight: ms.weight });
                if (hr.surfacePressureHpa !== null) pSurfEntries.push({ value: hr.surfacePressureHpa, weight: ms.weight });
                if (hr.windMs !== null) {
                    windSamples.push({
                        speedMs: hr.windMs,
                        gustMs: hr.gustMs,
                        dirDeg: hr.windDeg ?? null,
                        weight: ms.weight
                    });
                }
                const weather = hr.weather || reportedWeather(hr.weatherCode, ms.modelId, hr.tempC, isNightHour);
                if (weather) weatherReports.push({ weather, weight: ms.weight });
            }

            const aHr = archiveHourLookup.get(h);
            if (aHr) {
                if (toNum(aHr.tempC) !== null) tempEntries.push({ value: toNum(aHr.tempC), weight: 1.0 });
                if (toNum(aHr.humidity) !== null) humEntries.push({ value: toNum(aHr.humidity), weight: 1.0 });
                if (toNum(aHr.dewPointC) !== null) dewEntries.push({ value: toNum(aHr.dewPointC), weight: 1.0 });
                if (toNum(aHr.precipMm) !== null) precipEntries.push({ value: toNum(aHr.precipMm), weight: 1.0 });
                if (toNum(aHr.cloudCoverPct) !== null) cloudEntries.push({ value: toNum(aHr.cloudCoverPct), weight: 1.0 });
                if (toNum(aHr.pressureMslHpa) !== null) pMslEntries.push({ value: toNum(aHr.pressureMslHpa), weight: 1.0 });
                if (toNum(aHr.surfacePressureHpa) !== null) pSurfEntries.push({ value: toNum(aHr.surfacePressureHpa), weight: 1.0 });
                if (toNum(aHr.soil0C) !== null) soilEntries.push({ value: toNum(aHr.soil0C), weight: 1.0 });
                if (toNum(aHr.windMs) !== null) {
                    windSamples.push({
                        speedMs: toNum(aHr.windMs),
                        gustMs: toNum(aHr.gustMs),
                        dirDeg: toNum(aHr.windDeg),
                        weight: 1.0
                    });
                }
                const weather = !aHr.weatherCodeFromDay && reportedWeather(aHr.weatherCode, 'Архив', aHr.tempC, isNightHour);
                if (weather) weatherReports.push({ weather, weight: 1 });
            }

            const cHr = compHours?.get(h);
            if (cHr) {
                if (cHr.precipProb !== null) probEntries.push({ value: cHr.precipProb, weight: 1.0 });
                if (cHr.pressureMslHpa !== null && !pMslEntries.length) pMslEntries.push({ value: cHr.pressureMslHpa, weight: 0.8 });
                if (cHr.surfacePressureHpa !== null && !pSurfEntries.length) pSurfEntries.push({ value: cHr.surfacePressureHpa, weight: 0.8 });
                if (cHr.soil0C !== null) soilEntries.push({ value: cHr.soil0C, weight: 1.0 });
            }

            const weather = chooseWeather(weatherReports.sort((a, b) => b.weight - a.weight).map(r => r.weather));
            if (weather) reportsByHour.set(h, weatherReports.some(r => isFreezingReport(r.weather))
                ? { ...weather, freezingReported: true } : weather);
            const mm = weightedMean(precipEntries);
            const prob = weightedMean(probEntries);
            const precipMm = mm === null ? null : +Math.max(0, mm).toFixed(2);
            const precipProb = prob === null ? null : Math.round(clamp(prob, 0, 100));
            precipByHour.set(h, { precipMm, precipProb });
            const rawTemp = weightedTrimmedMean(tempEntries);
            if (rawTemp === null) continue;

            const tempC = +rawTemp.toFixed(1);
            // 72 % is only a working value for the wet-bulb / phase maths of this hour;
            // the day is flagged as "humidity estimated" unless some hour had a real reading.
            if (humEntries.length) hoursWithHumidity++;
            const humidity = Math.round(clamp(weightedMean(humEntries) ?? 72, 10, 100));
            const dewPointC = +(weightedMean(dewEntries) ?? (tempC - (100 - humidity) / 5)).toFixed(1);
            const cloudCoverPct = Math.round(clamp(weightedMean(cloudEntries) ?? 50, 0, 100));
            const wind = blendWindVectors(windSamples);
            const soil0C = +(weightedMean(soilEntries) ?? (tempC * 0.45)).toFixed(1);
            const pObj = resolvePressure(weightedMean(pSurfEntries), weightedMean(pMslEntries), tempC);

            const wetBulbC = computeWetBulbC(tempC, humidity);
            const feelsC = computeApparentTempC(tempC, wind.windMs, humidity);
            const phaseObj = classifyPrecipPhase(tempC, humidity, precipMm, soil0C);
            const inferredCode = precipMm > 0.2 ? (phaseObj.phase === 'snow' ? 71 : 61) : cloudCoverPct > 75 ? 3 : cloudCoverPct > 35 ? 2 : 0;
            const wMeta = weather || wmoCodeToWeather(inferredCode, tempC, isNightHour);

            realHours.push({
                hour: h,
                hourStr: `${String(h).padStart(2, '0')}:00`,
                tempC,
                tempF: cToF(tempC),
                feelsC,
                wetBulbC,
                dewPointC,
                humidity, humidityEstimated: !humEntries.length,
                precipMm,
                precipProb,
                precipPhase: precipMm === null ? null : phaseObj.phase,
                windMs: wind.windMs,
                windMph: wind.windMph,
                gustMs: wind.gustMs,
                gustReported: Number.isFinite(wind.gustMs),
                gustCoverage: wind.gustCoverage,
                gustConsistent: wind.gustConsistent,
                windDeg: wind.windDeg,
                windDirShort: wind.windDirShort,
                pressureStationMm: pObj.stationMm,
                pressureMslMm: pObj.mslMm,
                pressureStationHpa: pObj.stationHpa,
                pressureMslHpa: pObj.mslHpa,
                cloudCoverPct, cloudEstimated: !cloudEntries.length,
                soil0C, soilEstimated: !soilEntries.length,
                weather: reportsByHour.get(h) || null,
                iconType: weather ? weather.icon : precipMm > 0 && phaseObj.phase === 'freezing_rain' ? 'freezing-rain' : precipMm > 0 && phaseObj.phase === 'sleet' ? 'sleet' : wMeta.icon
            });
        }
    }
    return { realHours, precipByHour, reportsByHour, hoursWithHumidity };
}
