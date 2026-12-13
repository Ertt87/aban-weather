import { MODEL_META } from './station.js';
import { toNum } from './model-math.js';

const STORMS = new Map([
    [95, 'Гроза'],
    [96, 'Гроза с небольшим градом'],
    [97, 'Сильная гроза'],
    [99, 'Гроза с сильным градом']
]);
export const UNKNOWN_CONDITION = { ru: 'Нет данных о погодном явлении', en: 'Unknown', icon: 'unknown' };

export function wmoCodeToWeather(code, tempC = 0, isNight = false) {
    const c = toNum(code);
    if (STORMS.has(c)) {
        const hail = c === 96 || c === 99;
        return { ru: STORMS.get(c), en: hail ? 'Thunderstorm with hail' : 'Thunderstorm', icon: hail ? 'thunder-hail' : 'thunderstorm' };
    }
    if (c === 0) return { ru: isNight ? 'Ясно' : 'Ясно', en: 'Clear', icon: isNight ? 'clear-night' : 'sunny' };
    if (c === 1) return { ru: 'Преимущественно ясно', en: 'Mostly clear', icon: isNight ? 'partly-cloudy-night' : 'mostly-sunny' };
    if (c === 2) return { ru: 'Малооблачно', en: 'Partly cloudy', icon: isNight ? 'partly-cloudy-night' : 'partly-sunny' };
    if (c === 3) return { ru: 'Пасмурно', en: 'Overcast', icon: isNight ? 'partly-cloudy-night' : 'cloudy' };
    if (c === 45 || c === 48) return { ru: 'Туман / дымка', en: 'Fog', icon: 'fog' };
    if (c === 56 || c === 57) {
        return { ru: 'Переохлаждённая морось', en: 'Freezing drizzle', icon: 'freezing-rain' };
    }
    if (c === 66 || c === 67) {
        return { ru: 'Ледяной дождь / гололёд', en: 'Freezing rain', icon: 'freezing-rain' };
    }
    if ((c >= 51 && c <= 55) || (c >= 61 && c <= 65) || (c >= 80 && c <= 82)) {
        if (tempC <= -1.0) return { ru: 'Осадки / снег', en: 'Snow / mixed', icon: 'cloudy-snow' };
        return { ru: c === 65 || c === 82 ? 'Дождь' : 'Небольшой дождь', en: 'Rain', icon: 'rain-cloudy' };
    }
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) {
        return { ru: c === 75 || c === 86 ? 'Сильный снег' : 'Небольшой снег', en: 'Snow', icon: c === 71 ? 'cloudy-snow' : 'snow' };
    }
    return { ru: 'Переменная облачность', en: 'Partly cloudy', icon: isNight ? 'partly-cloudy-night' : 'partly-sunny' };
}

export function googleCondToMeta(condObj, tempC = 0, isNight = false) {
    const type = String(condObj?.type || '').toUpperCase();
    const text = condObj?.description?.text || null;
    if (type.includes('THUNDER')) {
        const hail = type.includes('HAIL');
        return { icon: hail ? 'thunder-hail' : 'thunderstorm', ru: text || (hail ? 'Гроза с градом' : 'Гроза'), en: type.toLowerCase() };
    }
    if (/FREEZING_(RAIN|DRIZZLE)|ICE_RAIN/.test(type)) {
        return { icon: 'freezing-rain', ru: text || 'Ледяной дождь', en: type.toLowerCase() };
    }
    if (type.includes('SLEET') || type.includes('RAIN_AND_SNOW')) {
        return { icon: 'sleet', ru: text || 'Мокрый снег', en: type.toLowerCase() };
    }
    if (type.includes('SNOW') || type.includes('FLURRIES') || type.includes('BLIZZARD')) {
        return { icon: type.includes('CLOUDY') ? 'cloudy-snow' : 'snow', ru: text || 'Снег', en: type.toLowerCase() };
    }
    if (type.includes('RAIN') || type.includes('DRIZZLE') || type.includes('SHOWER')) {
        return { icon: tempC <= -1 ? 'cloudy-snow' : 'rain-cloudy', ru: text || 'Дождь', en: type.toLowerCase() };
    }
    if (type.includes('FOG') || type.includes('MIST') || type.includes('HAZE')) {
        return { icon: 'fog', ru: text || 'Туман', en: type.toLowerCase() };
    }
    if (type === 'CLEAR' || type === 'SUNNY') {
        return { icon: isNight ? 'clear-night' : 'sunny', ru: text || 'Ясно', en: type.toLowerCase() };
    }
    if (type === 'MOSTLY_CLEAR' || type === 'MOSTLY_SUNNY' || type === 'PARTLY_CLOUDY') {
        return { icon: isNight ? 'partly-cloudy-night' : 'mostly-sunny', ru: text || 'Малооблачно', en: type.toLowerCase() };
    }
    if (type.includes('CLOUDY') || type.includes('OVERCAST')) {
        return { icon: isNight ? 'partly-cloudy-night' : 'cloudy', ru: text || 'Облачно', en: type.toLowerCase() };
    }
    return {
        icon: isNight ? 'partly-cloudy-night' : 'partly-sunny',
        ru: text || 'Переменная облачность',
        en: type ? type.toLowerCase() : 'partly cloudy'
    };
}

export function reportedWeather(code, source, tempC, isNight) {
    if (toNum(code) === null) return null;
    return { ...wmoCodeToWeather(code, tempC, isNight), code: Number(code), source };
}

export function stormPriority(weather) {
    if (weather?.icon === 'thunder-hail') return weather.code === 99 ? 4 : 3;
    if (weather?.icon === 'thunderstorm') return weather.code === 97 ? 2 : 1;
    return 0;
}

// A separate flag keeps a freezing report even if a simultaneous storm wins the icon.
export function isFreezingReport(report) {
    return report?.icon === 'freezing-rain' || [56,57,66,67].includes(report?.code);
}

export function eventPriority(report) {
    if (stormPriority(report)) return 10 + stormPriority(report);
    if (isFreezingReport(report)) return 9;
    if (['snow','cloudy-snow','rain-cloudy','sleet'].includes(report?.icon)) return 4;
    if (report?.icon === 'fog') return 3;
    return 0;
}

// Inputs are in order of preference. Keep an explicit storm/hail signal even
// when a higher-weight model predicts rain for the same period.
export function chooseWeather(candidates) {
    return candidates.reduce((best, item) =>
        item && (!best || stormPriority(item) > stormPriority(best) ||
            (isFreezingReport(item) && !stormPriority(best) && !isFreezingReport(best))) ? item : best, null);
}

export function weatherLabel(weather) {
    const source = MODEL_META[weather.source]?.shortName || weather.source;
    return stormPriority(weather) && source ? `${weather.ru} (${source}${weather.dailyOnly ? ', за сутки' : ''})` : weather.ru;
}

// Choose the most significant weather that actually falls within a time interval.
// A daily code has no timestamp and cannot place a storm on the next morning.
export function intervalWeather(hours, periodReport, inferred) {
    const candidates = [periodReport, ...hours.map(h => h.weather)].filter(w => w?.icon && w.icon !== 'unknown');
    const best = candidates.reduce((a,b) => !a || eventPriority(b) > eventPriority(a) ? b : a, null);
    if (eventPriority(best)) return best;
    if (eventPriority(inferred)) return {...inferred, estimated:true};
    return best || inferred || UNKNOWN_CONDITION;
}
