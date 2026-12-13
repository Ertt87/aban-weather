import { SHIFT_END, SHIFT_START } from './station.js';
import { blendWindVectors, classifyPrecipPhase } from './physics.js';
import { localHourStart, sumPrecipIntervals } from './precipitation.js';
import { nightSlots, nightSummary, computeDayWindowStats } from './windows.js';
import { diffDaysIso } from './calendar.js';
import { diffOrNull } from './model-math.js';
import { UNKNOWN_CONDITION, wmoCodeToWeather, intervalWeather, weatherLabel } from './weather.js';

function conditionFromPeriod(mm, temp, humidity, cloud, soil, night) {
    if (mm === null || temp == null || (mm === 0 && cloud == null)) return UNKNOWN_CONDITION;
    const phase = classifyPrecipPhase(temp, humidity, mm, soil);
    const code = mm > 0 ? (phase.potentialPhase === 'snow' ? 71 : 61) : cloud > 75 ? 3 : cloud > 35 ? 2 : 0;
    return wmoCodeToWeather(code, temp, night);
}

export function finalizeDaysSequence(days, todayIso) {
    const sorted = days.map(day => ({ ...day })).sort((a, b) => a.isoDate.localeCompare(b.isoDate));
    for (let i = 0; i < sorted.length; i++) {
        const d = sorted[i];
        d.idx = i;
        d.offsetFromToday = diffDaysIso(d.isoDate, todayIso);
        if (d.hasForecast === false) continue;
        const isConsecutivePrev = i > 0 && diffDaysIso(d.isoDate, sorted[i - 1].isoDate) === 1;
        // null (not 0, and never a jump against a default value) when either day lacks pressure
        d.deltaP24hMm = isConsecutivePrev ? diffOrNull(d.pressureStationMm, sorted[i - 1].pressureStationMm) : null;

        d.deltaMslP24hMm = isConsecutivePrev ? diffOrNull(d.pressureMslMm, sorted[i - 1].pressureMslMm) : null;
        // True overnight: 20:00 of day d .. 08:00 of day d+1
        const nextDay = sorted[i + 1] && diffDaysIso(sorted[i + 1].isoDate, d.isoDate) === 1 ? sorted[i + 1] : null;
        const shiftHours = SHIFT_END - SHIFT_START;

        const intervals = [d, nextDay].flatMap(day => [
            ...(Array.isArray(day?.precipBlocks) ? day.precipBlocks : []), ...(day?.hours || []).map(h => h.precipInterval)
        ]);
        d.dayShiftPrecip = sumPrecipIntervals(intervals, localHourStart(d.isoDate, SHIFT_START), shiftHours);
        Object.assign(d, nightSummary(d, nextDay));
        if (d.precipMm == null && d.precipTimeBasis === 'interval-start') {
            d.precipMm = sumPrecipIntervals(intervals, localHourStart(d.isoDate, 0), 24).mm;
        }
        if (d.dataQuality?.estimateDayCondition) {
            const shift = computeDayWindowStats(d, 'day_shift');
            const high = shift.temperatureHours === shift.expectedHours ? shift.maxC : null;
            const condition = intervalWeather(shift.activeHours, null,
                conditionFromPeriod(d.dayShiftPrecip.mm, high, d.humidity, d.cloudCoverPct, d.soil0C, false));
            d.dayCond = condition.ru;
            d.dayCondEn = condition.en;
            d.iconType = condition.icon;
        }
        if (d.dataQuality?.estimateNightCondition) {
            const condition = conditionFromPeriod(d.nextNightPrecip.mm, d.nextNightMinC, d.humidity, d.cloudCoverPct, d.soil0C, true);
            d.nightCond = condition.ru;
            d.nightCondEn = condition.en;
            d.nightIconType = condition.icon;
        }
        const overnight = nightSlots(d, nextDay);
        if (overnight.length) {
            const nMin = d.nextNightMinC;
            const nPrecipSum = d.nextNightPrecip.mm;
            const nHum = Math.round(overnight.reduce((s, h) => s + (h.humidity ?? 75), 0) / overnight.length);
            const nSoil = +(overnight.reduce((s, h) => s + (h.soil0C ?? d.soil0C), 0) / overnight.length).toFixed(1);
            const nWind = blendWindVectors(overnight.map(h => ({
                speedMs: h.windMs, gustMs: h.gustMs, dirDeg: h.windDeg, weight: 1
            })));
            const nPhase = classifyPrecipPhase(nMin, nHum, nPrecipSum > 0 ? nPrecipSum : null, nSoil);

            d.nextNightPrecipType = nPhase.potentialShortRu;
            d.nextNightWindMs = d.nextNightStats.avgWindMs;
            d.nextNightGustMs = d.nextNightStats.maxGustMs;
            d.nextNightWindDirShort = nWind.windDirShort;
        }
        updateNightWeather(d, nextDay);
    }
    return sorted;
}

export function updateNightWeather(day, next) {
    const slots = nightSlots(day, next);
    const inferred = conditionFromPeriod(day.nextNightPrecipMm, day.nextNightMinC, day.humidity, day.cloudCoverPct, day.soil0C, true);
    const report = intervalWeather(slots, day.nightPeriodWeather, inferred);
    day.nextNightCond = weatherLabel(report);
    day.nextNightIconType = report.icon;
    day.nextNightSource = report.source || (report.estimated ? 'estimate' : null);
}
