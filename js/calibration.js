import { MODEL_META, OM_MODELS } from './station.js';
import { utcIsoToAbanParts } from './calendar.js';
import { clamp, toNum } from './model-math.js';

export function getModelWeight(modelId, offset, mosModels) {
    const meta = MODEL_META[modelId];
    if (!meta) return 0.1;
    let base;
    if (offset <= 1) base = meta.weights.short48h;
    else if (offset <= 9) base = meta.weights.med10d;
    else base = meta.weights.ext16d;

    const mult = mosModels?.[modelId]?.weightMultiplier ?? 1.0;
    return Math.max(0.01, base * mult);
}

// ============================================================================
// 1. ROLLING 14-DAY MOS CALIBRATION
// ============================================================================
export function computeRollingMos(previousRunsPayload) {
    const empty = {
        models: {},
        bestModelId: null,
        summaryRu: 'MOS: калибровка по прошлым прогонам недоступна'
    };
    if (!previousRunsPayload) return empty;

    const payload = previousRunsPayload.hourly ? previousRunsPayload : previousRunsPayload.data || previousRunsPayload;
    const hourly = payload?.hourly;
    if (!hourly || !Array.isArray(hourly.time) || !hourly.time.length) {
        return empty;
    }

    const times = hourly.time;
    const maxHours = Math.min(times.length, 14 * 24);
    const modelsOut = {};

    const resolveArr = (baseName, modelId) => {
        if (Array.isArray(hourly[`${baseName}_${modelId}`])) return hourly[`${baseName}_${modelId}`];
        if (modelId === 'ecmwf_ifs025' && Array.isArray(hourly[baseName])) return hourly[baseName];
        return null;
    };

    for (const modelId of OM_MODELS) {
        const actual = resolveArr('temperature_2m', modelId);
        if (!actual) continue;
        const prev1 = resolveArr('temperature_2m_previous_day1', modelId);
        const prev2 = resolveArr('temperature_2m_previous_day2', modelId);
        if (!prev1 && !prev2) continue;

        let absErrSum = 0;
        let absWeightSum = 0;
        let dayErrSum = 0;
        let dayWeightSum = 0;
        let nightErrSum = 0;
        let nightWeightSum = 0;
        let samples = 0;

        for (let i = 0; i < maxHours; i++) {
            const act = toNum(actual[i]);
            if (act === null) continue;
            const p1 = prev1 ? toNum(prev1[i]) : null;
            const p2 = prev2 ? toNum(prev2[i]) : null;
            if (p1 === null && p2 === null) continue;

            const parts = utcIsoToAbanParts(times[i]);
            const h = parts ? parts.hour : i % 24;
            const isDay = h >= 8 && h < 20;
            samples++;

            const pairs = [];
            if (p1 !== null) pairs.push({ err: p1 - act, w: 1.0 });
            if (p2 !== null) pairs.push({ err: p2 - act, w: 0.65 });

            for (const pair of pairs) {
                absErrSum += pair.w * Math.abs(pair.err);
                absWeightSum += pair.w;
                if (isDay) {
                    dayErrSum += pair.w * pair.err;
                    dayWeightSum += pair.w;
                } else {
                    nightErrSum += pair.w * pair.err;
                    nightWeightSum += pair.w;
                }
            }
        }

        if (samples < 4 || absWeightSum <= 0) continue;

        const maeC = +(absErrSum / absWeightSum).toFixed(2);
        const dayBiasC = +clamp(dayWeightSum > 0 ? dayErrSum / dayWeightSum : 0, -6, 6).toFixed(2);
        const nightBiasC = +clamp(nightWeightSum > 0 ? nightErrSum / nightWeightSum : 0, -6, 6).toFixed(2);
        const skillScore = +clamp(1 / (1 + maeC / 2.5), 0.1, 1.0).toFixed(3);

        modelsOut[modelId] = {
            maeC,
            dayBiasC,
            nightBiasC,
            samples,
            skillScore,
            weightMultiplier: 1.0
        };
    }

    const activeIds = Object.keys(modelsOut);
    if (!activeIds.length) return empty;

    const maes = activeIds.map((id) => modelsOut[id].maeC).sort((a, b) => a - b);
    const medianMae = maes[Math.floor(maes.length / 2)];
    let bestModelId = activeIds[0];

    for (const id of activeIds) {
        const m = modelsOut[id];
        m.weightMultiplier = +clamp((medianMae + 0.3) / (m.maeC + 0.3), 0.55, 1.65).toFixed(3);
        if (m.maeC < modelsOut[bestModelId].maeC) bestModelId = id;
    }

    const bestMeta = MODEL_META[bestModelId];
    const bestStats = modelsOut[bestModelId];
    return {
        models: modelsOut,
        bestModelId,
        // "MAE к анализу": the reference is each model's own latest analysis, NOT station observations,
        // so this ranks run-to-run consistency and must not be read as absolute forecast accuracy.
        referenceRu: 'собственный анализ модели',
        summaryRu: `MOS 14д: лидер ${bestMeta?.shortName || bestModelId} (MAE к анализу ${bestStats.maeC.toFixed(1)}°C, день ${bestStats.dayBiasC >= 0 ? '+' : ''}${bestStats.dayBiasC.toFixed(1)}°, ночь ${bestStats.nightBiasC >= 0 ? '+' : ''}${bestStats.nightBiasC.toFixed(1)}°)`
    };
}
