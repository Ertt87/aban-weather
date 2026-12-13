import { SHIFT_END, SHIFT_START } from './station.js';
import { blendWindVectors, classifyPrecipPhase } from './physics.js';
import { localHourStart, sumPrecipIntervals } from './precipitation.js';
import { nightSlots, nightSummary } from './windows.js';
import { diffDaysIso } from './calendar.js';
import { diffOrNull } from './model-math.js';
import { UNKNOWN_CONDITION, wmoCodeToWeather, stormPriority, chooseWeather, weatherLabel } from './weather.js';

function conditionFromPeriod(mm, temp, humidity, cloud, soil, night) {
    if (mm === null || temp == null) return UNKNOWN_CONDITION;
    const phase = classifyPrecipPhase(temp, humidity, mm, soil);
    const code = mm >= 1.5 ? (phase.potentialPhase === 'snow' ? 71 : 61) : cloud > 75 ? 3 : cloud > 35 ? 2 : 0;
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

        // True overnight: 20:00 of day d .. 08:00 of day d+1
        const nextDay = sorted[i + 1] && diffDaysIso(sorted[i + 1].isoDate, d.isoDate) === 1 ? sorted[i + 1] : null;
        const evening = (d.hours || []).filter((h) => h.hour >= SHIFT_END);
        const morning = (nextDay?.hours || []).filter((h) => h.hour < SHIFT_START);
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
            const condition = conditionFromPeriod(d.dayShiftPrecip.mm, d.maxC, d.humidity, d.cloudCoverPct, d.soil0C, false);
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
            const nHum = Math.round(overnight.reduce((s, h) => s + (h.humidity || 75), 0) / overnight.length);
            const nSoil = +(overnight.reduce((s, h) => s + (h.soil0C ?? d.soil0C), 0) / overnight.length).toFixed(1);
            const nWind = blendWindVectors(overnight.map(h => ({
                speedMs: h.windMs, gustMs: h.gustMs, dirDeg: h.windDeg, weight: 1
            })));
            const nPhase = classifyPrecipPhase(nMin, nHum, nPrecipSum > 0 ? nPrecipSum : null, nSoil);

            d.nextNightPrecipType = nPhase.potentialShortRu;
            d.nextNightWindMs = d.nextNightStats.avgWindMs;
            d.nextNightGustMs = d.nextNightStats.maxGustMs;
            d.nextNightWindDirShort = nWind.windDirShort;
            // The upcoming night uses this evening and tomorrow morning, never
            // a thunderstorm that already passed at 03:00 on the selected date.
            const nightReport = chooseWeather([
                d.nightPeriodWeather,
                ...evening.map(h => h.weather),
                ...morning.map(h => h.weather)
            ]);
            if (stormPriority(nightReport) || stormPriority({ icon: d.nightIconType })) {
                d.nextNightCond = weatherLabel(nightReport || UNKNOWN_CONDITION);
                d.nextNightIconType = nightReport?.icon || UNKNOWN_CONDITION.icon;
            } else {
                d.nextNightCond = d.nightCond;
                d.nextNightIconType = d.nightIconType;
            }
        }
    }
    return sorted;
}
