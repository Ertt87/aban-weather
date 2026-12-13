// ============================================================================
// ABAN METEO v4 — CONFIGURATION, CLIMATOLOGY & OFFLINE REFERENCE DATASET
// Station: п. Абан, Красноярский край (WMO 29485, 56.68°N, 96.07°E, 246m)
// ============================================================================

export const TEMP_QUANTILE_FIELDS = [
    'maxP10C', 'maxP25C', 'maxP75C', 'maxP90C', 'minP10C', 'minP25C', 'minP75C', 'minP90C'
];

export function hasEnsembleRange(day) {
    return day?.temperatureRange?.kind === 'ensemble' && TEMP_QUANTILE_FIELDS.every(key => Number.isFinite(day[key]));
}

export function temperatureRangeLabel(day) {
    if (hasEnsembleRange(day)) {
        const names = { ecmwf_ifs025_ensemble: 'ECMWF IFS', gfs_seamless_ensemble: 'GEFS', ecmwf_seasonal: 'ECMWF Seasonal' };
        const sources = Array.isArray(day.temperatureRange.sources) ? day.temperatureRange.sources : [];
        const labels = sources.filter(id => typeof id === 'string' && Object.hasOwn(names, id)).map(id => names[id]);
        const label = day.pentadId ? 'Средние суточные квантили ансамбля' : 'Квантили ансамбля';
        return labels.length ? label + ' · ' + labels.join(', ') : label;
    }
    if (day?.temperatureRange?.kind === 'estimate') return 'Расчётный диапазон';
    if (day?.temperatureRange?.kind === 'mixed') return 'Средние границы из разных источников';
    return 'Источник диапазона не указан';
}

export function missingForecastDay({ isoDate, idx, offsetFromToday, dayShort, dateStr, fullDateLabel, label, zone, isArchive }) {
    return {
        id: `day_${isoDate}`, idx, isoDate, offsetFromToday, dayShort, dateStr, fullDateLabel, label, zone, isArchive,
        hasForecast: false, confidencePct: null, maxC: null, minC: null, precipMm: null, hours: [],
        dataQuality: { roadRiskInputsAvailable: false, ensembleBacked: false }, modelBreakdown: {}
    };
}

export const ABAN_COORDS = {
    name: 'п. Абан',
    region: 'Красноярский край',
    wmoId: '29485',
    lat: 56.68,
    lon: 96.07,
    elev: 246,
    tz: 'Asia/Krasnoyarsk',
    utcOffsetHours: 7
};

export const STORAGE_KEYS = {
    WORK: 'aban_work_profiles_v1',
    CACHE_V4: 'aban_weather_cache_v4',
    NEAR_RESERVE: 'aban_near_72h_v1',
    GOOGLE_API_KEY: 'aban_wn3_api_key',
    LEGACY_API_KEY: 'aban_google_wn3_api_key',
    PREFS: 'aban_ui_prefs_v4',
    MOS_CACHE: 'aban_mos_calibration_v4',
    COMPANION_CACHE: 'aban_companion_soil_snow_v4',
    ARCHIVE_LRU: 'aban_archive_lru_v4'
};

export const MODEL_META = {
    google_wn3: {
        id: 'google_wn3',
        name: 'Google WeatherNext 3',
        shortName: 'WN3',
        color: '#c084fc',
        weights: { short48h: 0.28, med10d: 0.30, ext16d: 0.0 }
    },
    ecmwf_aifs025: {
        id: 'ecmwf_aifs025',
        name: 'ECMWF AIFS 0.25° (AI)',
        shortName: 'AIFS',
        color: '#22d3ee',
        weights: { short48h: 0.23, med10d: 0.25, ext16d: 0.34 }
    },
    ecmwf_ifs025: {
        id: 'ecmwf_ifs025',
        name: 'ECMWF IFS 0.25°',
        shortName: 'IFS',
        color: '#34d399',
        weights: { short48h: 0.22, med10d: 0.24, ext16d: 0.36 }
    },
    icon_seamless: {
        id: 'icon_seamless',
        name: 'DWD ICON Seamless',
        shortName: 'ICON',
        color: '#fbbf24',
        weights: { short48h: 0.14, med10d: 0.10, ext16d: 0.08 }
    },
    met_no: {
        id: 'met_no',
        name: 'MET Norway Global',
        shortName: 'MET.no',
        color: '#f472b6',
        weights: { short48h: 0.07, med10d: 0.04, ext16d: 0.0 }
    },
    gfs_seamless: {
        id: 'gfs_seamless',
        name: 'NOAA GFS Seamless',
        shortName: 'GFS',
        color: '#fb7185',
        weights: { short48h: 0.06, med10d: 0.07, ext16d: 0.22 }
    }
};

export const SHIFT_START = 8;
export const SHIFT_END = 20;

export const TIME_WINDOWS = {
    full: {
        id: 'full',
        label: '24 часа (00:00–24:00)',
        shortLabel: '00–24ч',
        isHourActive: () => true
    },
    day_shift: {
        id: 'day_shift',
        label: 'Дневная смена (08:00–20:00)',
        shortLabel: '08–20ч',
        // Half-open [08, 20): together with the night window this covers the day exactly once.
        // With both ends included, 08:00 and 20:00 were counted in the day AND the night window.
        isHourActive: (h) => h >= SHIFT_START && h < SHIFT_END
    },
    daylight: {
        id: 'daylight',
        label: 'Световой день (астрономия Абана)',
        shortLabel: 'Световой',
        isHourActive: (h, day) => {
            const sr = Number.isFinite(day?.astronomy?.sunriseHour) ? day.astronomy.sunriseHour : 7;
            const ss = Number.isFinite(day?.astronomy?.sunsetHour) ? day.astronomy.sunsetHour : 18;
            return h >= sr && h <= ss;
        }
    },
    night: {
        id: 'night',
        label: 'Ночь (20:00–08:00)',
        shortLabel: '20–08ч',
        isHourActive: (h) => h >= SHIFT_END || h < SHIFT_START
    }
};

// ============================================================================
// ABAN SEASONAL ESTIMATE (two harmonics, observation period unverified)
// Seasonal anchors: Jan -15.2/-24.5, Apr +6.8/-4.8, Jul +25.6/+12.4,
//                    Oct +4.8/-4.2, Nov -6.5/-14.5
// ============================================================================
const OMEGA = (2 * Math.PI) / 365;
const SNOW_SEASON_NORM = Math.pow(1.7 / 2.45, 1.7) * Math.pow(0.75 / 2.45, 0.75);

function getDayOfYear(dateIso) {
    if (dateIso instanceof Date && !Number.isNaN(dateIso.getTime())) {
        const start = Date.UTC(dateIso.getUTCFullYear(), 0, 0);
        return Math.max(1, Math.min(366, Math.floor((dateIso.getTime() - start) / 86400000)));
    }
    const str = String(dateIso || '').slice(0, 10);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (match) {
        const y = Number(match[1]);
        const m = Number(match[2]) - 1;
        const d = Number(match[3]);
        const utc = Date.UTC(y, m, d);
        const start = Date.UTC(y, 0, 0);
        return Math.max(1, Math.min(366, Math.round((utc - start) / 86400000)));
    }
    const now = new Date(Date.now() + ABAN_COORDS.utcOffsetHours * 3600000);
    const start = Date.UTC(now.getUTCFullYear(), 0, 0);
    return Math.max(1, Math.min(366, Math.floor((now.getTime() - start) / 86400000)));
}

/**
 * Smooth 2-harmonic daily seasonal estimates for п. Абан.
 * @param {string|Date} dateIso - Date in 'YYYY-MM-DD' format
 * @returns {{ climMaxC: number, climMinC: number, climMeanC: number, climPrecipMm: number, climSnowDepthCm: number }}
 */
export function getAbanClimatology(dateIso) {
    const doy = getDayOfYear(dateIso);
    const c1 = Math.cos(OMEGA * doy);
    const s1 = Math.sin(OMEGA * doy);
    const c2 = Math.cos(2 * OMEGA * doy);
    const s2 = Math.sin(2 * OMEGA * doy);

    const climMaxC = +(5.5326 - 20.0782 * c1 - 3.9138 * s1 - 0.7790 * c2 + 0.7226 * s2).toFixed(1);
    const climMinC = +(-5.2362 - 17.8576 * c1 - 4.7024 * s1 - 0.9610 * c2 + 0.0773 * s2).toFixed(1);
    const climMeanC = +((climMaxC + climMinC) / 2).toFixed(1);

    // Continental forest-steppe daily precipitation normal (~445 mm/year)
    const rawPrecip = 1.32 - 0.90 * Math.cos(OMEGA * (doy - 19)) + 0.18 * Math.cos(2 * OMEGA * (doy - 19));
    const climPrecipMm = +Math.max(0.42, rawPrecip).toFixed(2);

    // Snow cover season in Aban: mid-October (~DOY 286) through late April (~DOY 114)
    let climSnowDepthCm = 0;
    if (doy >= 286 || doy <= 114) {
        const span = 365 - 286 + 114; // 193 days
        const x = doy >= 286 ? doy - 286 : doy + 365 - 286;
        const u = Math.max(0, Math.min(1, x / span));
        const bell = (Math.pow(u, 1.7) * Math.pow(1 - u, 0.75)) / SNOW_SEASON_NORM;
        climSnowDepthCm = +Math.max(0, Math.min(41, 39.0 * bell)).toFixed(1);
    }

    return { climMaxC, climMinC, climMeanC, climPrecipMm, climSnowDepthCm };
}

export function getAbanNowParts(atMs = Date.now()) {
    const local = new Date(atMs + ABAN_COORDS.utcOffsetHours * 3600000);
    return { isoDate: local.toISOString().slice(0, 10), hour: local.getUTCHours() };
}

export const OM_MODELS = ['ecmwf_ifs025', 'ecmwf_aifs025', 'icon_seamless', 'gfs_seamless'];
