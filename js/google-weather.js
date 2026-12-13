import { localHourStart, precipInterval, reportedInterval, sumPrecipIntervals, weatherTimeMs } from './precipitation.js';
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
            const rawMaxC = toNum(gd.maxTemperature?.degrees);
            const rawMinC = toNum(gd.minTemperature?.degrees);
            const rawWindMs = parseGoogleSpeedMs(dayF.wind?.speed ?? nightF.wind?.speed);
            const rawGustMs = parseGoogleSpeedMs(dayF.wind?.gust ?? nightF.wind?.gust);
            const dayMeta = googleCondToMeta(dayF.weatherCondition, rawMaxC ?? 0, false);
            const nightMeta = googleCondToMeta(nightF.weatherCondition, rawMinC ?? 0, true);
            const qpfDay = toNum(dayF.precipitation?.qpf?.quantity);
            const qpfNight = toNum(nightF.precipitation?.qpf?.quantity);
            if ([rawMaxC, rawMinC, qpfDay, qpfNight].every(v => v === null) && !dayF.weatherCondition && !nightF.weatherCondition) continue;

            const parts = [reportedInterval(dayF.interval, qpfDay), reportedInterval(nightF.interval, qpfNight)].filter(Boolean);
            precipBlocks.push(...parts);

            const dayStartMs = localHourStart(isoDate, 0);
            const dayEndMs = localHourStart(isoDate, 24);
            const startMs = weatherTimeMs(gd?.interval?.startTime);
            const endMs = weatherTimeMs(gd?.interval?.endTime);
            const isCalendarDay = startMs === dayStartMs && endMs === dayEndMs;

            const periodStartIso = Number.isFinite(startMs) ? new Date(startMs).toISOString() : new Date(localHourStart(isoDate, 7)).toISOString();
            const periodEndIso = Number.isFinite(endMs) ? new Date(endMs).toISOString() : new Date(localHourStart(isoDate, 31)).toISOString();
            const period07to07 = !isCalendarDay && [rawMaxC, rawMinC, rawWindMs, rawGustMs].some(v => v !== null)
                ? { basis: '07-07', startIso: periodStartIso, endIso: periodEndIso, maxC: rawMaxC, minC: rawMinC, windMs: rawWindMs, gustMs: rawGustMs }
                : null;

            dailyByDate.set(isoDate, {
                intervalBasis: isCalendarDay ? '00-24' : '07-07',
                temperatureHours: isCalendarDay ? 24 : 0,
                windHours: isCalendarDay && rawWindMs !== null ? 24 : 0,
                maxC: isCalendarDay ? rawMaxC : null,
                minC: isCalendarDay ? rawMinC : null,
                dayWeather: dayF.weatherCondition ? { ...dayMeta, source: 'google_wn3' } : null,
                nightWeather: nightF.weatherCondition ? { ...nightMeta, source: 'google_wn3' } : null,
                precipDay: toNum(dayF.precipitation?.probability?.percent),
                precipNight: toNum(nightF.precipitation?.probability?.percent),
                precipMm: null, // Filled below only if the reports cover this local calendar day.
                humidity: toNum(dayF.relativeHumidity ?? nightF.relativeHumidity),
                uv: toNum(dayF.uvIndex),
                windMs: isCalendarDay ? rawWindMs : null,
                windMaxMs: isCalendarDay ? rawWindMs : null,
                windMeanMs: null,
                windStat: isCalendarDay && rawWindMs !== null ? 'max' : null,
                gustMs: isCalendarDay ? rawGustMs : null,
                windDeg: isCalendarDay ? toNum(dayF.wind?.direction?.degrees ?? nightF.wind?.direction?.degrees) : null,
                cloudCoverPct: toNum(dayF.cloudCover),
                period07to07
            });
        }
    }

    for (const isoDate of new Set([...dailyByDate.keys(), ...hourlyByDate.keys()])) {
        const hMap = hourlyByDate.get(isoDate);
        const hEntries = hMap ? [...hMap.entries()] : [];
        const temps = hEntries.map(([, h]) => h.tempC).filter(v => v !== null);
        const winds = hEntries.map(([, h]) => h.windMs).filter(v => v !== null);
        const gusts = hEntries.map(([, h]) => h.gustMs).filter(v => v !== null);
        const hourlyPrecip = hEntries.map(([hour, h]) => precipInterval(localHourStart(isoDate, hour), 1, h.precipMm)).filter(Boolean);
        const fullPrecip = sumPrecipIntervals([...hourlyPrecip, ...precipBlocks], localHourStart(isoDate, 0), 24).mm;

        let day = dailyByDate.get(isoDate);
        if (!day) {
            if (temps.length !== 24 && winds.length !== 24 && fullPrecip === null) continue;
            day = {
                intervalBasis: '00-24',
                temperatureHours: temps.length,
                windHours: winds.length,
                maxC: null,
                minC: null,
                dayWeather: null,
                nightWeather: null,
                precipDay: null,
                precipNight: null,
                precipMm: null,
                humidity: null,
                uv: null,
                windMs: null,
                windMaxMs: null,
                windMeanMs: null,
                windStat: null,
                gustMs: null,
                windDeg: null,
                cloudCoverPct: null,
                period07to07: null
            };
            dailyByDate.set(isoDate, day);
        }

        if (temps.length === 24) {
            day.maxC = +Math.max(...temps).toFixed(1);
            day.minC = +Math.min(...temps).toFixed(1);
            day.temperatureHours = 24;
            day.intervalBasis = '00-24';
        } else if (day.intervalBasis !== '00-24') {
            day.temperatureHours = temps.length;
        }

        if (winds.length === 24) {
            day.windMaxMs = +Math.max(...winds).toFixed(1);
            day.windMeanMs = +(winds.reduce((a, b) => a + b, 0) / 24).toFixed(1);
            day.windMs = day.windMaxMs;
            day.windStat = 'max';
            day.windHours = 24;
            if (gusts.length === 24) day.gustMs = +Math.max(...gusts).toFixed(1);
        } else if (day.intervalBasis !== '00-24') {
            day.windHours = winds.length;
        }

        day.precipMm = fullPrecip;
    }
    return { hourlyByDate, dailyByDate, precipBlocks, current: google.current || null };
}
