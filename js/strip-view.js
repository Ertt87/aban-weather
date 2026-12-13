import { $, escapeHtml, num, ZONE_BADGE_META, getZoneMeta } from './display.js';
import { getWeatherSvg } from './charts.js';
import { computeFieldOpsMetrics } from './physics.js';
import { previousDays } from './period.js';
import { hasEnsembleRange, temperatureRangeLabel } from './station.js';
import { buildPentadSummary, hasDryWindow } from './summaries.js';

export function createStripView({ state, getSelectedPeriodDays, visiblePage, format }) {
  const { formatSnowCm, formatTempCompact, formatPrecip } = format;

  const FILTER_LABELS = {
    frost: 'Заморозки',
    ice_blizzard: 'Гололедица/Метель',
    precip: 'Осадки ≥15%',
    clear: 'Сухие окна',
  };

  function matchesRiskFilter(day, filterKey, prevDays = []) {
    if (filterKey === 'all') return true;
    if (day.hasForecast === false) return false;
    if (filterKey === 'frost') return day.minC < 0;
    if (filterKey === 'ice_blizzard') {
      const ops = computeFieldOpsMetrics(day, prevDays);
      return ['moderate', 'high', 'severe'].includes(ops.roadRisk.level);
    }
    if (filterKey === 'precip') {
      return (day.precipDay ?? 0) >= 15 || (day.precipNight ?? 0) >= 15 || (day.precipMm ?? 0) >= 0.5;
    }
    if (filterKey === 'clear') {
      return hasDryWindow(day);
    }
    return true;
  }

  function renderForecastStrip() {
    const container = $('forecastStripContainer');
    const period = getSelectedPeriodDays();
    const view = visiblePage(period);
    const days = view.days;
    if (!container || !days.length) return;
    $('pageControls').hidden = view.pages <= 1;
    $('pageBack').disabled = view.page === 0;
    $('pageForward').disabled = view.page + 1 >= view.pages;
    $('pagePosition').textContent = (view.start + 1) + '–' + (view.start + days.length) + ' из ' + period.length + ' дней';
    $('pageDate').min = period[0].isoDate;
    $('pageDate').max = period.at(-1).isoDate;
    $('pageDate').value = days.find(d => d.id === state.selectedDayId)?.isoDate || days[0].isoDate;

    const firstDay = days[0];
    const lastDay = days[days.length - 1];
    $('stripSectionTitle').textContent = `Прогноз: ${firstDay.dateStr} – ${lastDay.dateStr} (${days.length} сут.)`;

    const frostCount = days.filter((d) => matchesRiskFilter(d, 'frost')).length;
    const iceCount = days.filter((d, i) => matchesRiskFilter(d, 'ice_blizzard', previousDays(period, view.start + i))).length;
    const precipCount = days.filter((d) => matchesRiskFilter(d, 'precip')).length;
    const clearCount = days.filter((d) => matchesRiskFilter(d, 'clear')).length;

    $('filterBtn-all').textContent = `Все (${days.length})`;
    $('filterLabel-frost').textContent = `Заморозки (${frostCount})`;
    $('filterLabel-ice_blizzard').textContent = `Гололедица/Метель (${iceCount})`;
    $('filterLabel-precip').textContent = `Осадки ≥15% (${precipCount})`;
    $('filterLabel-clear').textContent = `Сухие окна (${clearCount})`;

    ['all', 'frost', 'ice_blizzard', 'precip', 'clear'].forEach((f) => {
      const btn = $(`filterBtn-${f}`);
      btn?.classList.toggle('is-active', state.filter === f);
      btn?.setAttribute('aria-pressed', String(state.filter === f));
    });

    const matchedCount = state.filter === 'all'
      ? days.length
      : state.filter === 'frost'
      ? frostCount
      : state.filter === 'ice_blizzard'
      ? iceCount
      : state.filter === 'precip'
      ? precipCount
      : clearCount;

    const emptyNotice = $('filterEmptyNotice');
    if (emptyNotice) {
      const showEmpty = state.filter !== 'all' && matchedCount === 0;
      emptyNotice.classList.toggle('hidden', !showEmpty);
      if (showEmpty && $('filterEmptyText')) {
        $('filterEmptyText').textContent = `На этой странице нет дней по фильтру «${FILTER_LABELS[state.filter] || state.filter}».`;
      }
    }

    const usePentad = view.group;
    $('stripHint').textContent = usePentad ? 'Пятидневки по суточным данным. Выберите период для просмотра первого дня.' :
      state.timeWindow === 'night' ? 'Ночь с выбранной даты до 08:00 следующих суток. Фильтры учитывают сутки.' :
      'Выберите дату для просмотра по часам.';
    container.classList.toggle('forecast-strip--pentad', usePentad);

    if (usePentad) {
      const pentads = buildPentadSummary(days);
      container.innerHTML = pentads
        .map((p) => {
          const isSel = Array.isArray(p.dayIds) ? p.dayIds.includes(state.selectedDayId) : p.id === state.selectedDayId;
          const matched = state.filter === 'all' || p.dayIds.some(id => {
            const index = days.findIndex(d => d.id === id);
            return index >= 0 && matchesRiskFilter(days[index], state.filter, previousDays(period, view.start + index));
          });
          const zMeta = ZONE_BADGE_META[p.zone] || ZONE_BADGE_META.subseasonal;
          const showSpread = p.zone === 'extended_ensemble' || p.zone === 'subseasonal';
          const iconType = p.precipMm === null ? 'unknown' : p.precipPhase === 'snow' ? 'snow' : p.precipPhase === 'sleet' ? 'sleet' : p.precipMm > 5 ? 'rain-cloudy' : 'partly-sunny';

          return `<button type="button" data-day-id="${escapeHtml(p.id)}" aria-pressed="${isSel}" class="glass-card day-card ${matched ? '' : 'day-card-dimmed'} ${isSel ? 'day-card-active' : ''}">
            <div class="flex items-center justify-between gap-1">
              <span class="zone-pill ${zMeta.cls}">${escapeHtml(zMeta.short)}</span>
              <span class="text-[10px] font-mono text-slate-400">${num(p.dayCount)} дн.</span>
            </div>
            <div class="mt-1">
              <div class="text-xs font-extrabold ${isSel ? 'text-sky-300' : 'text-white'}">${escapeHtml(p.label)}</div>
              <div class="text-[10px] font-mono text-slate-400">Экстр.: ${formatTempCompact(p.absMinC)}..${formatTempCompact(p.absMaxC)}</div>
            </div>
            <div class="my-2 flex items-center justify-center">${getWeatherSvg(iconType, 'w-11 h-11')}</div>
            <div class="flex flex-col gap-1">
              <div class="flex items-baseline justify-between font-mono">
                <span class="text-sm font-extrabold text-white">${formatTempCompact(p.maxC, p.maxF)}</span>
                <span class="text-xs font-bold ${p.minC < 0 ? 'text-cyan-300' : 'text-slate-400'}">${formatTempCompact(p.minC, p.minF)}</span>
              </div>
              ${showSpread && Number.isFinite(p.minP25C) && Number.isFinite(p.maxP75C) ? `<div title="${escapeHtml(temperatureRangeLabel(p))}" class="text-[10px] font-mono text-purple-300">${hasEnsembleRange(p) ? 'P25–P75' : 'Диапазон'}: ${formatTempCompact(p.minP25C)}..${formatTempCompact(p.maxP75C)}</div>` : ''}
              <div class="flex items-center justify-between text-[10px] font-mono pt-1" style="border-top:1px solid rgba(30,41,59,0.85)">
                <span class="text-cyan-300">${formatPrecip(p.precipMm)} • ${p.snowDepthCm === null ? '❄ —' : `❄${formatSnowCm(p.snowDepthCm, p.dataQuality?.snowEstimated)}см${p.snowKnownDays < p.dayCount ? ` (${p.snowKnownDays}/${p.dayCount}д)` : ''}`}</span>
                <span class="text-slate-300 font-bold">${escapeHtml(p.windDirShort || '—')}</span>
              </div>
            </div>
          </button>`;
        })
        .join('');
      return;
    }

    container.innerHTML = days
      .map((day, idx) => {
        const isSelected = day.id === state.selectedDayId;
        const isMatch = matchesRiskFilter(day, state.filter, previousDays(period, view.start + idx));
        if (day.hasForecast === false) {
          return `<button type="button" data-day-id="${escapeHtml(day.id)}"${isSelected ? ' aria-current="date"' : ''} class="glass-card day-card ${isSelected ? 'day-card-active' : ''} ${!isMatch ? 'day-card-dimmed' : ''}">
            <span class="font-bold">${escapeHtml(day.dayShort)}, ${escapeHtml(day.dateStr)}</span>
            <span class="text-xs text-slate-400">Нет прогноза</span></button>`;
        }
        const zMeta = getZoneMeta(day);
        const night = state.timeWindow === 'night';
        const range = night ? day.nextNightStats || {} : day;
        const amount = night ? day.nextNightPrecipMm : day.precipMm;
        const showSpread = !night && (day.zone === 'extended_ensemble' || day.zone === 'subseasonal' || day.offsetFromToday >= 10);
        const maxPrecip = night ? day.nextNightPrecipProb : Math.max(...[day.precipDay, day.precipNight].filter(Number.isFinite));
        const iconName = state.timeWindow === 'night' ? day.nextNightIconType : day.iconType;
        const storm = iconName === 'thunderstorm' || iconName === 'thunder-hail';

        return `<button type="button" data-day-id="${escapeHtml(day.id)}"${isSelected ? ' aria-current="date"' : ''} class="glass-card day-card ${isSelected ? 'day-card-active' : ''} ${!isMatch ? 'day-card-dimmed' : ''}">
          <div class="flex items-center justify-between gap-1">
            <span class="zone-pill ${zMeta.cls}">${escapeHtml(zMeta.short)}</span>
            ${num(day.snowDepthCm) > 0 ? `<span class="text-[10px] font-mono text-cyan-300">❄${formatSnowCm(day.snowDepthCm, day.dataQuality?.snowEstimated, 0)}см</span>` : ''}
          </div>
          <div class="mt-1">
            <div class="text-xs font-extrabold ${isSelected ? 'text-sky-300' : 'text-white'}">${escapeHtml(day.dayShort)}, ${escapeHtml(day.dateStr)}</div>
            <div class="text-[10px] font-mono text-slate-400 truncate">${day.retainedAtIso ? 'Из прежнего прогноза' : night ? 'Ночь 20–08 ч' : escapeHtml(day.label || '')}</div>
          </div>
          <div class="my-2 flex items-center justify-center">${getWeatherSvg(iconName || 'unknown', 'w-11 h-11')}</div>
          ${storm ? `<div class="text-xs text-amber-300">${escapeHtml(state.timeWindow === 'night' ? day.nextNightCond : day.dayCond)}</div>` : ''}
          <div class="flex flex-col gap-1">
            <div class="flex items-baseline justify-between font-mono">
              <span class="text-sm font-extrabold text-white">${formatTempCompact(range.maxC, range.maxF)}</span>
              <span class="text-xs font-bold ${range.minC < 0 ? 'text-cyan-300' : 'text-slate-400'}">${formatTempCompact(range.minC, range.minF)}</span>
            </div>
            ${showSpread && Number.isFinite(day.minP25C) && Number.isFinite(day.maxP75C) ? `<div title="${escapeHtml(temperatureRangeLabel(day))}" class="text-[10px] font-mono text-purple-300 truncate">${hasEnsembleRange(day) ? 'P25–P75' : 'Диапазон'}: ${formatTempCompact(day.minP25C)}..${formatTempCompact(day.maxP75C)}</div>` : ''}
            <div class="flex items-center justify-between text-[10px] font-mono pt-1" style="border-top:1px solid rgba(30,41,59,0.85)">
              <span class="text-cyan-300">${escapeHtml(formatPrecip(amount, maxPrecip))}</span>
              <span class="text-slate-300 font-bold">${escapeHtml((night ? day.nextNightWindDirShort : day.windDirShort) || '—')}</span>
            </div>
          </div>
        </button>`;
      })
      .join('');
  }

  return renderForecastStrip;
}
