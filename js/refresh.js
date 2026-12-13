import { buildUnifiedDataset, mergeArchiveDaysIntoDataset } from './ensemble.js';

// A displayed file is a view, never a calibration source or part of the new live forecast.
export function prepareForecast(bundle, previous) {
    const forecast = buildUnifiedDataset(bundle);
    const usable = forecast.days.some(day => !day.isArchive && day.hasForecast === true);
    if (!usable) {
        if (bundle.isPartial) return null;
        throw new Error('Нет прогноза на сегодня и последующие дни');
    }
    const history = (previous?.importedSnapshot ? [] : previous?.days || []).filter(day => day.isArchive &&
        day.archiveSource === 'history' && day.hasForecast !== false &&
        day.isoDate < forecast.days[0].isoDate);
    const dataset = history.length ? mergeArchiveDaysIntoDataset(forecast, history) : forecast;
    return { forecast, dataset };
}

// A successful download and a durable cache write are independent outcomes.
export function commitForecast(selection, save, load) {
    const { forecast, dataset } = selection;
    const state = { dataset, snapshotOrigin: 'live', lastRefreshError: null, storageWarning: null };
    if (forecast.isPartial) return state;
    const result = save(forecast);
    if (!result.ok) {
        const disk = load();
        state.storageWarning = { savedAt: disk?.cacheSavedAtIso || null };
    }
    return state;
}
