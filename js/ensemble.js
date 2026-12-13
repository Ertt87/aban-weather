import { addDaysIso, diffDaysIso, formatAbanTimestamp } from './calendar.js';
import { toNum } from './model-math.js';
import { computeRollingMos } from './calibration.js';
import { normalizeSources } from './providers.js';
import { buildZoneDayRecord } from './forecast-day.js';
import { finalizeDaysSequence } from './sequence.js';
import { currentConditions } from './current.js';

export { computeRollingMos } from './calibration.js';
export { computeDayWindowStats } from './windows.js';
export { hasDryWindow, buildPentadSummary } from './summaries.js';

// ============================================================================
// 2. BUILD UNIFIED DATASET v4
// ============================================================================
export function buildUnifiedDataset(rawBundle = {}, options = {}) {
    const mode = rawBundle.mode || 'hybrid';
    const preferredOmModel = rawBundle.preferredOmModel || 'multi';
    const latencyMs = Math.round(toNum(rawBundle.latencyMs) ?? 0);

    const mos = computeRollingMos(rawBundle.previousRuns);
    const { omModelsData, companionData, googleData, metNoData, ensMap, activeModels } = normalizeSources(rawBundle, mode);

    // Resolve "today" in Asia/Krasnoyarsk (UTC+7)
    const receivedMs = Date.parse(rawBundle.fetchedAtIso);
    const receivedAtIso = new Date(Number.isFinite(receivedMs) ? receivedMs : Date.now()).toISOString();
    const abanNow = formatAbanTimestamp(receivedAtIso);
    const todayIso = options.todayIso || abanNow.isoDate;
    const currentHour = abanNow.hour;

    // Collect all dates across active sources
    const dateSet = new Set();
    for (const m of Object.values(omModelsData)) {
        for (const d of m.dailyByDate.keys()) dateSet.add(d);
        for (const [date, hours] of m.hourlyByDate) {
            // The first midnight accumulation may precede the requested forecast range.
            if ([...hours.values()].some(h => h.tempC !== null || h.weatherCode !== null)) dateSet.add(date);
        }
    }
    for (const d of googleData.dailyByDate.keys()) dateSet.add(d);
    for (const d of googleData.hourlyByDate.keys()) dateSet.add(d);
    for (const d of metNoData.hourlyByDate.keys()) dateSet.add(d);
    for (const d of metNoData.dailyByDate.keys()) dateSet.add(d);
    for (const d of ensMap.keys()) dateSet.add(d);

    const archiveMap = new Map();
    const rawArchiveList = Array.isArray(rawBundle.customArchive)
        ? rawBundle.customArchive
        : Array.isArray(rawBundle.customArchive?.days)
        ? rawBundle.customArchive.days
        : [];
    for (const a of rawArchiveList) {
        if (!a?.isoDate) continue;
        const iso = String(a.isoDate).slice(0, 10);
        archiveMap.set(iso, a);
        dateSet.add(iso);
    }

    // Keep forecast dates selectable even when a provider returns only part of its horizon.
    const horizon = ensMap.size ? 35 : Object.keys(omModelsData).length ? 16 :
        googleData.dailyByDate.size || googleData.hourlyByDate.size || metNoData.hourlyByDate.size ? 10 : 0;
    for (let off = 0; off < horizon; off++) dateSet.add(addDaysIso(todayIso, off));

    const sortedDates = [...dateSet].sort();
    const rawDays = sortedDates.map((isoDate) =>
        buildZoneDayRecord({
            isoDate,
            offsetFromToday: diffDaysIso(isoDate, todayIso),
            activeModelIds: activeModels,
            mode,
            preferredOmModel,
            omModelsData,
            companionData,
            googleData,
            metNoData,
            ensQ: ensMap.get(isoDate) || null,
            mos,
            rawArchiveDay: archiveMap.get(isoDate) || null
        })
    );

    const days = finalizeDaysSequence(rawDays, todayIso);
    const { airQuality, current, controlPoint } = currentConditions({
        days, todayIso, currentHour, receivedAtIso, rawBundle, mode, googleData, mos
    });

    const sourceType =
        mode === 'google_wn3'
            ? 'live_google_wn3'
            : mode === 'open_meteo'
            ? 'live_open_meteo'
            : activeModels.includes('google_wn3')
            ? 'live_super_ensemble'
            : 'live_multi_ensemble';

    const forecastDayCount = days.filter(d => !d.isArchive && d.hasForecast).length;
    const sourceLabel =
        mode === 'google_wn3'
            ? 'WeatherNext 3 Live (Абан)'
            : !activeModels.length && ensMap.size
            ? `Ансамбль Open-Meteo · дней с прогнозом: ${forecastDayCount}`
            : mode === 'open_meteo'
            ? `Open-Meteo ${forecastDayCount}д (${preferredOmModel})`
            : `Супер-Ансамбль (${activeModels.length} мод. • ${forecastDayCount}д)`;

    return {
        version: 4,
        sourceType,
        sourceLabel,
        syncedAt: abanNow.label,
        receivedAtIso,
        latencyMs,
        isPartial: Boolean(rawBundle.isPartial),
        activeModels,
        channels: rawBundle.channels || {},
        errors: rawBundle.errors || {},
        mos,
        airQuality,
        current,
        controlPoint,
        days
    };
}

// ============================================================================
// 3. MERGE CUSTOM HISTORICAL ARCHIVE RANGES (Best Match + Recent)
// ============================================================================
export function mergeArchiveDaysIntoDataset(dataset, archiveInput) {
    if (!dataset || !Array.isArray(dataset.days)) return dataset;

    const rawList = Array.isArray(archiveInput)
        ? archiveInput
        : Array.isArray(archiveInput?.days)
        ? archiveInput.days
        : [];
    if (!rawList.length) return dataset;

    const existingToday = dataset.days.find((d) => d.offsetFromToday === 0) || dataset.days.find((d) => !d.isArchive) || dataset.days[0];
    const todayIso = existingToday?.isoDate || formatAbanTimestamp().isoDate;

    const byIso = new Map(dataset.days.map((d) => [d.isoDate, d]));

    for (const raw of rawList) {
        if (!raw?.isoDate || raw.hasForecast === false) continue;
        const isoDate = String(raw.isoDate).slice(0, 10);
        const existing = byIso.get(isoDate);
        // Never overwrite deterministic/ensemble forecast days with archive
        if (existing && !existing.isArchive && existing.offsetFromToday >= 0) continue;

        // If already canonical archive DayRecord, preserve/update safely
        if (raw.version === 4 || (raw.zone === 'archive' && Array.isArray(raw.hours) && raw.archiveSource === 'history' && raw.astronomy)) {
            byIso.set(isoDate, { ...raw, archiveSource: 'history', id: `day_${isoDate}`, zone: 'archive', isArchive: true, confidencePct: null });
            continue;
        }

        const normalized = buildZoneDayRecord({
            isoDate,
            offsetFromToday: Math.min(-1, diffDaysIso(isoDate, todayIso)),
            activeModelIds: [],
            mode: 'archive',
            preferredOmModel: null,
            omModelsData: {},
            companionData: null,
            googleData: null,
            metNoData: null,
            ensQ: null,
            mos: null,
            rawArchiveDay: raw
        });
        normalized.archiveSource = 'history';
        normalized.archiveProvider = raw.archiveProvider || 'unknown';
        const received = raw.archiveReceivedAtIso || archiveInput.savedAtMs;
        normalized.archiveReceivedAtIso = received && Number.isFinite(new Date(received).getTime())
            ? new Date(received).toISOString() : null;
        normalized.archiveFromCache = !!archiveInput.fromCache;
        normalized.archiveStale = !!archiveInput.stale;
        normalized.zone = 'archive';
        normalized.isArchive = true;
        normalized.confidencePct = null;
        normalized.label = diffDaysIso(isoDate, todayIso) === -1 ? 'Вчера (Архив)' : 'Архив';

        byIso.set(isoDate, normalized);
    }

    const mergedDays = finalizeDaysSequence([...byIso.values()], todayIso);
    return {
        ...dataset,
        days: mergedDays
    };
}
