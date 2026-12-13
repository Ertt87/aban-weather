import { OM_MODELS } from './station.js';
import { toNum } from './model-math.js';
import { aggregateEnsembleQuantiles } from './quantiles.js';
import { parseOpenMeteoMulti, parseOpenMeteoCompanion } from './open-meteo.js';
import { parseGoogleWeather } from './google-weather.js';
import { parseMetNo } from './met-norway.js';

function parseEnsemble35(ensemble35) {
    const qMap = new Map();
    if (!ensemble35) return qMap;

    if (!ensemble35.dailyQuantiles && ensemble35.daily) {
        ensemble35 = aggregateEnsembleQuantiles([{ source: ensemble35.sources?.[0], payload: ensemble35 }]);
    }
    if (Array.isArray(ensemble35.dailyQuantiles)) {
        for (const row of ensemble35.dailyQuantiles) {
            if (!row?.isoDate || [row.maxP50C, row.minP50C, row.precipP50Mm, row.windP50Ms].every(v => toNum(v) === null)) continue;
            const sources = row.sources ?? (ensemble35.sources?.length === 1 ? ensemble35.sources : []);
            qMap.set(String(row.isoDate).slice(0, 10), { ...row, sources });
        }
        return qMap;
    }
    return qMap;
}

/** Translate provider-specific timestamps, field names and units once at the input boundary. */
export function normalizeSources(rawBundle, mode) {
    const omModelsData = mode === 'google_wn3' ? {} : parseOpenMeteoMulti(rawBundle.openMeteoMulti);
    const companionData = parseOpenMeteoCompanion(rawBundle.openMeteoCompanion);
    const googleData = mode === 'open_meteo' ? { hourlyByDate: new Map(), dailyByDate: new Map(), current: null } : parseGoogleWeather(rawBundle.google);
    const metNoData = mode === 'open_meteo' || mode === 'google_wn3' ? { hourlyByDate: new Map(), dailyByDate: new Map() } : parseMetNo(rawBundle.metNo);
    const ensMap = mode === 'google_wn3' ? new Map() : parseEnsemble35(rawBundle.ensemble35);

    const activeModels = [];
    if (mode !== 'open_meteo' && (googleData.dailyByDate.size || googleData.hourlyByDate.size || googleData.current)) {
        activeModels.push('google_wn3');
    }
    for (const omId of OM_MODELS) {
        if (omModelsData[omId]) activeModels.push(omId);
    }
    if (mode === 'hybrid' && (metNoData.dailyByDate.size || metNoData.hourlyByDate.size)) {
        activeModels.push('met_no');
    }
    return { omModelsData, companionData, googleData, metNoData, ensMap, activeModels };
}
