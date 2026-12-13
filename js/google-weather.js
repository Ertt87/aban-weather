import { localHourStart, reportedInterval, sumPrecipIntervals } from './precipitation.js';
import { utcIsoToAbanParts } from './calendar.js';
import { clamp, toNum } from './model-math.js';
import { googleCondToMeta } from './weather.js';

export function parseGoogleSpeedMs(speedObj) {
    const val = toNum(speedObj?.value);
    if (val === null) return null;
    const unit = String(speedObj?.unit || 'KILOMETERS_PER_HOUR').toUpperCase();
    if (unit === 'METERS_PER_SECOND') return val;
    if (unit === 'MILES_PER_HOUR') return val * 0.44704;
    return val / 3.6;
}

export function parseGoogleWeather(google) {
    const hourlyByDate = new Map();
    const dailyByDate = new Map();
    const precipBlocks = [];
    if (!google) return { hourlyByDate, dailyByDate, precipBlocks, current: null };

    const ingestHours = (arr) => {
        if (!Array.isArray(arr)) return;
        for (const gh of arr) {
            const isoStr = gh?.interval?.startTime || gh?.time;
            let parts = isoStr ? utcIsoToAbanParts(isoStr) : null;
            if (!parts && gh?.displayDateTime?.year) {
                const dt = gh.displayDateTime;
                parts = {
                    isoDate: `${dt.year}-${String(dt.month).padStart(2, '0')}-${String(dt.day).padStart(2, '0')}`,
                    hour: clamp(Number(dt.hours) || 0, 0, 23)
                };
            }
            if (!parts) continue;
            const tempC = toNum(gh.temperature?.degrees);
            const interval = gh.interval?.startTime ? gh.interval : { startTime: new Date(localHourStart(parts.isoDate, parts.hour)).toISOString() };
            // Google's ForecastHour/HistoryHour represents one explicit interval.
            const bounds = reportedInterval(interval, 0, 1);
            const oneHour = bounds?.durationHours === 1;
            const amount = oneHour ? toNum(gh.precipitation?.qpf?.quantity) : null;
            const probability = oneHour ? toNum(gh.precipitation?.probability?.percent) : null;
            if (tempC === null && amount === null && probability === null && !gh.weatherCondition) continue;
            if (!hourlyByDate.has(parts.isoDate)) hourlyByDate.set(parts.isoDate, new Map());
            const ws = parseGoogleSpeedMs(gh.wind?.speed);
            const wg = parseGoogleSpeedMs(gh.wind?.gust);
            const meta = googleCondToMeta(gh.weatherCondition, tempC, !gh.isDaytime);
            hourlyByDate.get(parts.isoDate).set(parts.hour, {
                tempC,
                feelsC: toNum(gh.feelsLikeTemperature?.degrees),
                humidity: toNum(gh.relativeHumidity),
                dewPointC: toNum(gh.dewPoint?.degrees),
                precipProb: probability,
                precipMm: amount,
                cloudCoverPct: toNum(gh.cloudCover),
                pressureMslHpa: toNum(gh.airPressure?.meanSeaLevelMillibars),
                windMs: ws,
                gustMs: wg,
                windDeg: toNum(gh.wind?.direction?.degrees),
                uv: toNum(gh.uvIndex),
                condRu: meta.ru,
                weather: gh.weatherCondition ? { ...meta, source: 'google_wn3' } : null,
                iconType: meta.icon
            });
        }
    };

    ingestHours(google.historyHours);
    ingestHours(google.forecastHours);

    if (Array.isArray(google.forecastDays)) {
        for (const gd of google.forecastDays) {
            let isoDate = null;
            if (gd?.displayDate?.year) {
                isoDate = `${gd.displayDate.year}-${String(gd.displayDate.month).padStart(2, '0')}-${String(gd.displayDate.day).padStart(2, '0')}`;
            } else if (gd?.interval?.startTime) {
                isoDate = utcIsoToAbanParts(gd.interval.startTime)?.isoDate || null;
            }
            if (!isoDate) continue;

            const dayF = gd.daytimeForecast || {};
            const nightF = gd.nighttimeForecast || {};
            const maxC = toNum(gd.maxTemperature?.degrees);
            const minC = toNum(gd.minTemperature?.degrees);
            const dayMeta = googleCondToMeta(dayF.weatherCondition, maxC ?? 0, false);
            const nightMeta = googleCondToMeta(nightF.weatherCondition, minC ?? 0, true);
            const qpfDay = toNum(dayF.precipitation?.qpf?.quantity);
            const qpfNight = toNum(nightF.precipitation?.qpf?.quantity);
            if ([maxC, minC, qpfDay, qpfNight].every(v => v === null) && !dayF.weatherCondition && !nightF.weatherCondition) continue;

            const parts = [reportedInterval(dayF.interval, qpfDay), reportedInterval(nightF.interval, qpfNight)].filter(Boolean);
            precipBlocks.push(...parts);
            dailyByDate.set(isoDate, {
                maxC,
                minC,
                dayWeather: dayF.weatherCondition ? { ...dayMeta, source: 'google_wn3' } : null,
                nightWeather: nightF.weatherCondition ? { ...nightMeta, source: 'google_wn3' } : null,
                precipDay: toNum(dayF.precipitation?.probability?.percent),
                precipNight: toNum(nightF.precipitation?.probability?.percent),
                precipMm: null, // Filled below only if the reports cover this local calendar day.
                humidity: toNum(dayF.relativeHumidity ?? nightF.relativeHumidity),
                uv: toNum(dayF.uvIndex),
                windMs: parseGoogleSpeedMs(dayF.wind?.speed ?? nightF.wind?.speed),
                gustMs: parseGoogleSpeedMs(dayF.wind?.gust ?? nightF.wind?.gust),
                windDeg: toNum(dayF.wind?.direction?.degrees ?? nightF.wind?.direction?.degrees),
                cloudCoverPct: toNum(dayF.cloudCover)
            });
        }
    }

    for (const [isoDate, day] of dailyByDate) {
        day.precipMm = sumPrecipIntervals(precipBlocks, localHourStart(isoDate, 0), 24).mm;
    }
    return { hourlyByDate, dailyByDate, precipBlocks, current: google.current || null };
}
