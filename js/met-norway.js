import { blendWindVectors } from './physics.js';
import { localHourStart, precipInterval, sumPrecipIntervals, weatherTimeMs } from './precipitation.js';
import { utcIsoToAbanParts } from './calendar.js';
import { toNum } from './model-math.js';

export function parseMetNo(metNo) {
    const hourlyByDate = new Map();
    const dailyByDate = new Map();
    const precipBlocks = [];
    const series = metNo?.properties?.timeseries;
    if (!Array.isArray(series)) return { hourlyByDate, dailyByDate };

    for (const item of series) {
        const parts = utcIsoToAbanParts(item.time);
        if (!parts) continue;
        const det = item.data?.instant?.details || {};
        const tempC = toNum(det.air_temperature);
        const next1 = item.data?.next_1_hours?.details || {};
        const next6 = item.data?.next_6_hours?.details || {};
        const p1 = toNum(next1.precipitation_amount);
        const p6 = toNum(next6.precipitation_amount);
        const startMs = weatherTimeMs(item.time);
        const block = precipInterval(startMs, 6, p6);
        if (block) precipBlocks.push(block);
        const hourly = precipInterval(startMs, 1, p1);
        if (tempC === null && !hourly && !block) continue;

        if (!hourlyByDate.has(parts.isoDate)) hourlyByDate.set(parts.isoDate, new Map());
        hourlyByDate.get(parts.isoDate).set(parts.hour, {
            tempC,
            humidity: toNum(det.relative_humidity),
            dewPointC: toNum(det.dew_point_temperature),
            windMs: toNum(det.wind_speed),
            gustMs: toNum(det.wind_speed_of_gust),
            windDeg: toNum(det.wind_from_direction),
            pressureMslHpa: toNum(det.air_pressure_at_sea_level),
            cloudCoverPct: toNum(det.cloud_area_fraction),
            precipMm: hourly?.mm ?? null
        });
    }

    for (const [isoDate, hMap] of hourlyByDate.entries()) {
        if (hMap.size < 4) continue;
        const vals = [...hMap.values()];
        const temps = vals.map((v) => v.tempC).filter(Number.isFinite);
        if (!temps.length) continue;
        const winds = vals.map((v) => v.windMs).filter((v) => v !== null);
        const gusts = vals.map((v) => v.gustMs).filter((v) => v !== null);
        const midnight = localHourStart(isoDate, 0);
        const hourly = [...hMap].map(([hour, h]) => precipInterval(localHourStart(isoDate, hour), 1, h.precipMm));
        const dailyPrecip = sumPrecipIntervals([...hourly, ...precipBlocks], midnight, 24);
        const wAvg = blendWindVectors(vals.filter((v) => v.windMs !== null).map((v) => ({ speedMs: v.windMs, gustMs: v.gustMs, dirDeg: v.windDeg, weight: 1 })));
        dailyByDate.set(isoDate, {
            intervalBasis: '00-24',
            temperatureHours: temps.length,
            windHours: winds.length,
            maxC: +Math.max(...temps).toFixed(1),
            minC: +Math.min(...temps).toFixed(1),
            precipMm: dailyPrecip.mm,
            windMs: winds.length ? +Math.max(...winds).toFixed(1) : null,
            windMaxMs: winds.length === 24 ? +Math.max(...winds).toFixed(1) : null,
            windMeanMs: winds.length === 24 ? +(winds.reduce((a, b) => a + b, 0) / 24).toFixed(1) : null,
            windStat: winds.length === 24 ? 'max' : null,
            gustMs: gusts.length ? +Math.max(...gusts).toFixed(1) : null,
            windDeg: wAvg.windDeg
        });
    }

    return { hourlyByDate, dailyByDate, precipBlocks };
}
