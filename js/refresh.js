import { finalizeDaysSequence } from './sequence.js';
import { getAbanNowParts } from './station.js';
import { diffDaysIso } from './calendar.js';
import { buildUnifiedDataset, mergeArchiveDaysIntoDataset } from './ensemble.js';

// The first three local dates are protected as whole daily records. A re-save
// never renews their receipt time or grafts an old field onto a fresh day.
function keepNearDays(latest, previous, reserve) {
    const today = getAbanNowParts(Date.parse(latest.receivedAtIso)).isoDate;
    const prior = new Map();
    for (const snapshot of [previous, reserve]) {
        if (!snapshot || snapshot.importedSnapshot || snapshot.sourceType === 'reference_wn3') continue;
        for (const day of snapshot.days || []) {
            const offset = diffDaysIso(day.isoDate, today);
            const received = day.retainedAtIso || snapshot.receivedAtIso;
            if (offset < 0 || offset > 2 || day.isArchive || !day.hasForecast ||
                !Number.isFinite(Date.parse(received)) || Date.parse(received) > Date.parse(latest.receivedAtIso)) continue;
            const existing = prior.get(day.isoDate);
            if (!existing || Date.parse(existing.retainedAtIso) < Date.parse(received)) {
                prior.set(day.isoDate, { ...day, retainedAtIso: received,
                    retainedSource: day.retainedSource || snapshot.sourceLabel, offsetFromToday: offset });
            }
        }
    }
    const days = latest.days.map(day => !day.hasForecast && prior.has(day.isoDate) ? prior.get(day.isoDate) : day);
    if (!days.some(day => day.retainedAtIso)) return latest;
    return { ...latest, days: finalizeDaysSequence(days,today) };
}

// A displayed file is a view, never a calibration source or part of the new live forecast.
export function prepareForecast(bundle, previous, reserve = null) {
    const incoming = buildUnifiedDataset(bundle);
    const usable = incoming.days.some(day => !day.isArchive && day.hasForecast === true);
    if (!usable) {
        if (bundle.isPartial) return null;
        throw new Error('Нет прогноза на сегодня и последующие дни');
    }
    const forecast = keepNearDays(incoming, previous, reserve);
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
