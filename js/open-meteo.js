import { OM_MODELS } from './station.js';
import { openMeteoHourSlots } from './precipitation.js';
import { toNum } from './model-math.js';

function snowDepthToCm(val, unitHint) {
    const n = toNum(val);
    if (n === null) return null;
    if (unitHint === 'cm') return +Math.max(0, n).toFixed(1);
    if (unitHint === 'm') return +Math.max(0, n * 100).toFixed(1);
    return +Math.max(0, n > 1.5 ? n : n * 100).toFixed(1);
}

export function parseOpenMeteoMulti(payload) {
    const byModel = {};
    if (!payload) return byModel;

    const extractOne = (src, modelId, allowUnsuffixed) => {
        const hMap = new Map();
        const dMap = new Map();
        const hourly = src?.hourly;
        const daily = src?.daily;

        const hVar = (name) => {
            if (hourly?.[`${name}_${modelId}`]) return hourly[`${name}_${modelId}`];
            if (allowUnsuffixed && hourly?.[name]) return hourly[name];
            return null;
        };
        const dVar = (name) => {
            if (daily?.[`${name}_${modelId}`]) return daily[`${name}_${modelId}`];
            if (allowUnsuffixed && daily?.[name]) return daily[name];
            return null;
        };

        if (hourly && Array.isArray(hourly.time)) {
            const tArr = hVar('temperature_2m');
            const wmoArr = hVar('weather_code');
            if (tArr || wmoArr || hVar('precipitation') || hVar('precipitation_probability')) {
                const appArr = hVar('apparent_temperature');
                const rhArr = hVar('relative_humidity_2m');
                const dewArr = hVar('dew_point_2m');
                const pArr = hVar('precipitation');
                const probArr = hVar('precipitation_probability');
                const rArr = hVar('rain');
                const sArr = hVar('snowfall');
                const pmslArr = hVar('pressure_msl');
                const psurfArr = hVar('surface_pressure');
                const cldArr = hVar('cloud_cover');
                const wsArr = hVar('wind_speed_10m');
                const wdArr = hVar('wind_direction_10m');
                const wgArr = hVar('wind_gusts_10m');

                for (const parts of openMeteoHourSlots(hourly.time)) {
                    const { instantIndex: i, precipIndex: p } = parts;
                    const tempC = toNum(tArr?.[i]);
                    if ([tempC, wmoArr?.[i], pArr?.[p], probArr?.[p]].every(v => toNum(v) === null)) continue;
                    if (!hMap.has(parts.isoDate)) hMap.set(parts.isoDate, new Map());
                    hMap.get(parts.isoDate).set(parts.hour, {
                        tempC,
                        feelsC: toNum(appArr?.[i]),
                        precipProb: toNum(probArr?.[p]),
                        humidity: toNum(rhArr?.[i]),
                        dewPointC: toNum(dewArr?.[i]),
                        precipMm: toNum(pArr?.[p]),
                        rainMm: toNum(rArr?.[p]),
                        snowfallCm: toNum(sArr?.[p]),
                        weatherCode: toNum(wmoArr?.[i]),
                        pressureMslHpa: toNum(pmslArr?.[i]),
                        surfacePressureHpa: toNum(psurfArr?.[i]),
                        cloudCoverPct: toNum(cldArr?.[i]),
                        windMs: toNum(wsArr?.[i]),
                        windDeg: toNum(wdArr?.[i]),
                        gustMs: toNum(wgArr?.[i])
                    });
                }
            }
        }

        if (daily && Array.isArray(daily.time)) {
            const maxArr = dVar('temperature_2m_max');
            const minArr = dVar('temperature_2m_min');
            const wmoArr = dVar('weather_code');
            if (maxArr || minArr || wmoArr || dVar('precipitation_sum') || dVar('wind_speed_10m_max')) {
                const pArr = dVar('precipitation_sum');
                const rArr = dVar('rain_sum');
                const sArr = dVar('snowfall_sum');
                const wsArr = dVar('wind_speed_10m_max');
                const wgArr = dVar('wind_gusts_10m_max');
                const wdArr = dVar('wind_direction_10m_dominant');

                for (let i = 0; i < daily.time.length; i++) {
                    const isoDate = String(daily.time[i]).slice(0, 10);
                    const maxC = toNum(maxArr?.[i]);
                    const minC = toNum(minArr?.[i]);
                    if ([maxC, minC, wmoArr?.[i], pArr?.[i], wsArr?.[i]].every(v => toNum(v) === null)) continue;
                    dMap.set(isoDate, {
                        intervalBasis: '00-24',
                        dailyProduct: true,
                        maxC,
                        minC,
                        weatherCode: toNum(wmoArr?.[i]),
                        precipMm: toNum(pArr?.[i]),
                        rainMm: toNum(rArr?.[i]),
                        snowfallCm: toNum(sArr?.[i]),
                        windMs: toNum(wsArr?.[i]),
                        windMaxMs: toNum(wsArr?.[i]),
                        windStat: toNum(wsArr?.[i]) !== null ? 'max' : null,
                        gustMs: toNum(wgArr?.[i]),
                        windDeg: toNum(wdArr?.[i])
                    });
                }
            }
        }

        if (hMap.size || dMap.size) {
            byModel[modelId] = { hourlyByDate: hMap, dailyByDate: dMap };
        }
    };

    const hasExplicitModels = OM_MODELS.some(
        (m) => payload.hourly?.[`temperature_2m_${m}`] || payload.daily?.[`temperature_2m_max_${m}`]
    );
    for (const m of OM_MODELS) {
        if (payload[m] && (payload[m].hourly || payload[m].daily)) {
            extractOne(payload[m], m, true);
        } else {
            extractOne(payload, m, !hasExplicitModels && m === 'ecmwf_ifs025');
        }
    }
    return byModel;
}

export function parseOpenMeteoCompanion(payload) {
    const hourlyByDate = new Map();
    const dailyByDate = new Map();
    if (!payload) return { hourlyByDate, dailyByDate };

    const snowUnit = payload.hourly_units?.snow_depth;
    const h = payload.hourly;
    if (h && Array.isArray(h.time)) {
        for (const parts of openMeteoHourSlots(h.time)) {
            const { instantIndex: i, precipIndex: p } = parts;
            if (!hourlyByDate.has(parts.isoDate)) hourlyByDate.set(parts.isoDate, new Map());
            hourlyByDate.get(parts.isoDate).set(parts.hour, {
                precipProb: toNum(h.precipitation_probability?.[p]),
                snowDepthCm: snowDepthToCm(h.snow_depth?.[i], snowUnit),
                soil0C: toNum(h.soil_temperature_0cm?.[i] ?? h.soil_temperature_0_to_7cm?.[i]),
                soil6C: toNum(h.soil_temperature_6cm?.[i]),
                soil18C: toNum(h.soil_temperature_18cm?.[i]),
                soil54C: toNum(h.soil_temperature_54cm?.[i]),
                soilMoisture0: toNum(h.soil_moisture_0_to_1cm?.[i]),
                pressureMslHpa: toNum(h.pressure_msl?.[i]),
                surfacePressureHpa: toNum(h.surface_pressure?.[i])
            });
        }
    }

    const d = payload.daily;
    if (d && Array.isArray(d.time)) {
        for (let i = 0; i < d.time.length; i++) {
            const isoDate = String(d.time[i]).slice(0, 10);
            dailyByDate.set(isoDate, {
                uv: toNum(d.uv_index_max?.[i]),
                precipProbMax: toNum(d.precipitation_probability_max?.[i]),
                shortwaveRadMj: toNum(d.shortwave_radiation_sum?.[i])
            });
        }
    }

    return { hourlyByDate, dailyByDate };
}
