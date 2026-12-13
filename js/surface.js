import { clamp, toNum, resolvePressure, roundOne } from './model-math.js';

export function avgArr(arr) {
    const vals = arr.filter((v) => v !== null && v !== undefined && Number.isFinite(v));
    return vals.length ? +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : null;
}

export function surfaceConditions({ compHours, compDaily, rawArchiveDay, googleData, isoDate, clim, astronomy,
    realHours, hoursWithHumidity, maxC, minC, dayMeanC, precipMm }) {
    const compHourVals = compHours ? [...compHours.values()] : [];

    // Snow depth: modelled value when the archive / companion channel delivered one, otherwise the
    // climatological normal — explicitly flagged, never a silent "0 cm" in the middle of winter.
    const compSnowVals = compHourVals.map((c) => c.snowDepthCm).filter((v) => v !== null && v !== undefined);
    const modelledSnowCm =
        toNum(rawArchiveDay?.snowDepthCm) ?? (compSnowVals.length ? Math.max(0, ...compSnowVals) : null);
    const snowEstimated = modelledSnowCm === null;
    const snowDepthCm = modelledSnowCm ?? clim.climSnowDepthCm;

    // Soil profile: same honesty rule — without archive / companion data the values below are an
    // air-temperature heuristic and every consumer (UI, field-ops cards) must be able to tell.
    const modelledSoil0C = toNum(rawArchiveDay?.soil0C) ?? avgArr(compHourVals.map((c) => c.soil0C));
    const layer = key => toNum(rawArchiveDay?.[key]) ?? avgArr(compHourVals.map(c => c[key]));
    const modelled = { soil0C: modelledSoil0C, soil6C: layer('soil6C'), soil18C: layer('soil18C'), soil54C: layer('soil54C') };
    const soil0C = modelled.soil0C ?? (dayMeanC === null ? null : roundOne(dayMeanC * 0.84));
    const soil6C = modelled.soil6C ?? (soil0C === null ? null : roundOne(soil0C * 0.86 + 0.3));
    const soil18C = modelled.soil18C ?? (soil6C === null ? null : roundOne(soil6C * 0.8 + 0.7));
    const soil54C = modelled.soil54C ?? (soil18C === null ? null : roundOne(soil18C * 0.7 + 1.5));
    const soilEstimatedByDepth = Object.fromEntries(Object.entries({ soil0C, soil6C, soil18C, soil54C })
        .map(([key, value]) => [key, modelled[key] === null && value !== null]));
    const soilEstimated = Object.values(soilEstimatedByDepth).some(Boolean);

    // Humidity / dew point: without archive, hourly or Google data the numbers come from a formula.
    // They still feed the precipitation-phase logic, but are flagged so charts do not plot them as data.
    const modelledHumidity =
        toNum(rawArchiveDay?.humidity) ??
        (realHours.length && hoursWithHumidity > 0 ? avgArr(realHours.map((h) => h.humidity)) : null) ??
        toNum(googleData?.dailyByDate?.get(isoDate)?.humidity);
    const humidityEstimated = modelledHumidity === null;
    const humidity = Math.round(
        clamp(
            modelledHumidity ?? 74 - (maxC - minC) * 1.1 + Math.min(18, precipMm * 3),
            25,
            98
        )
    );
    const dewPointC =
        toNum(rawArchiveDay?.dewPointC) ??
        (realHours.length ? avgArr(realHours.map((h) => h.dewPointC)) : null) ??
        (dayMeanC === null ? null : roundOne(dayMeanC - (100 - humidity) / 5));

    const cloudCoverPct = Math.round(
        clamp(
            toNum(rawArchiveDay?.cloudCoverPct) ??
                (realHours.length ? avgArr(realHours.map((h) => h.cloudCoverPct)) : null) ??
                toNum(googleData?.dailyByDate?.get(isoDate)?.cloudCoverPct) ??
                (precipMm > 0.5 ? 78 : 42),
            0,
            100
        )
    );

    const avgHourSurf = realHours.length ? avgArr(realHours.map((h) => h.pressureStationHpa)) : null;
    const avgHourMsl = realHours.length ? avgArr(realHours.map((h) => h.pressureMslHpa)) : null;
    const compSurf = avgArr(compHourVals.map((c) => c.surfacePressureHpa));
    const compMsl = avgArr(compHourVals.map((c) => c.pressureMslHpa));

    // All-null beyond the modelled range (days 17–35, daily-only archive): no pressure is invented
    const pObj = resolvePressure(
        toNum(rawArchiveDay?.surfacePressureHpa) ?? avgHourSurf ?? compSurf,
        toNum(rawArchiveDay?.pressureMslHpa) ?? avgHourMsl ?? compMsl,
        dayMeanC ?? avgArr(realHours.map((h) => h.tempC)) ?? 0
    );

    const uv = Math.round(
        clamp(
            toNum(compDaily?.uv) ??
                toNum(googleData?.dailyByDate?.get(isoDate)?.uv) ??
                Math.max(0, Math.round((astronomy.daylightHours - 6) * 0.45)),
            0,
            11
        )
    );
    return {
        snowDepthCm, snowEstimated, soil0C, soil6C, soil18C, soil54C, soilEstimated, soilEstimatedByDepth,
        humidity, humidityEstimated, dewPointC, cloudCoverPct, pObj, uv
    };
}
