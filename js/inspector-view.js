import { snapshotTimeText } from './snapshot.js';
import { $, escapeHtml, num, PRECIP_PHASE_LABELS, isClimatologyOnlyDay, getZoneMeta } from './display.js';
import { getWeatherSvg, renderDiurnalChart } from './charts.js';
import { computeDayWindowStats } from './windows.js';
import { hourRangeLabel } from './precipitation.js';
import { previousDays } from './period.js';
import { TIME_WINDOWS, temperatureRangeLabel } from './station.js';
import { cToF, computeFieldOpsMetrics, toFiniteNumber } from './physics.js';

export function createInspectorView({ state, getAllDays, getSelectedPeriodDays, getUiChartState, handleSelectHour, format }) {
  const { formatTemp, formatTempCompact, formatTempSecondary, formatSoilCompact, formatWind,
    formatPrecip, formatShiftPrecip, formatSignedInt, getPressurePair } = format;

  function selectedWindow(day) {
    return computeDayWindowStats(day, state.timeWindow, getAllDays()[day.idx + 1]);
  }

  function drawHourlyWindow(day) {
    const night = state.timeWindow === 'night';
    const stats = selectedWindow(day);
    const hours = stats.hours;
    const hasReadings = hours.some(h => (!h.isSynthetic && Number.isFinite(h.tempC)) ||
      Number.isFinite(h.precipMm) || Number.isFinite(h.precipProb) || h.weather?.ru);
    $('hourlyChartTitle').textContent = night ? 'Ночь · 20:00–08:00 следующих суток' : 'Почасовой прогноз';
    updateSelectedHourBar(day, stats);
    const chartDay = { ...day, hours: hasReadings ? hours : [], astronomy: night ? null : day.astronomy };
    renderDiurnalChart($('diurnalChartContainer'), chartDay, getUiChartState(), handleSelectHour);
    revealSelectedHour();
  }

  function updateSelectedHourBar(day, winStats) {
    const winCfg = TIME_WINDOWS[state.timeWindow] || TIME_WINDOWS.full;
    const hours = winStats.hours || [];
    const selPt = hours.find(p => p.hour === state.selectedHourSlot);

    $('inspectorWindowLabel').textContent = `Окно: ${winCfg.shortLabel}`;
    $('diurnalWindowAvgTemp').textContent = formatTemp(winStats.avgC, winStats.avgF);
    $('diurnalWindowMinMax').textContent = winStats.temperatureHours < winStats.expectedHours ?
      'Температура за ' + winStats.temperatureHours + ' из ' + winStats.expectedHours + ' ч' : `Min/Max: ${formatTempCompact(winStats.minC)} .. ${formatTempCompact(winStats.maxC)}`;

    $('selectedHourPrecipLabel').textContent = selPt ? `Осадки ${hourRangeLabel(selPt.hour)}` : 'Осадки за час';
    if (selPt?.isSynthetic && ![selPt.tempC, selPt.precipMm, selPt.precipProb].some(Number.isFinite) && !selPt.weather?.ru) {
      $('selectedHourTitle').textContent = 'Нет данных на ' + selPt.hourStr;
      $('selectedHourTemp').textContent = day.minC != null && day.maxC != null
        ? 'За сутки ' + formatTempCompact(day.minC) + ' … ' + formatTempCompact(day.maxC) : '—';
      $('selectedHourWetBulb').textContent = 'Без почасовой оценки';
      $('diurnalWindowWind').textContent = '—';
      $('diurnalWindowPressure').textContent = '';
      $('diurnalWindowPrecip').textContent = '—';
      $('diurnalWindowSoil').textContent = '';
    } else if (selPt) {
      const pPair = getPressurePair(selPt);
      const phaseRu = PRECIP_PHASE_LABELS[selPt.precipPhase] || selPt.precipPhase;
      const tomorrow = state.timeWindow === 'night' && selPt.hour < 8;
      $('selectedHourTitle').textContent = (tomorrow ? 'Следующие сутки' : 'Час') + ' (' + selPt.hourStr + '):';
      $('selectedHourTemp').textContent = `${formatTemp(selPt.tempC, selPt.tempF)} (Ощущ. ${formatTemp(selPt.feelsC)})`;
      $('selectedHourWetBulb').textContent = `Tw: ${formatTempCompact(selPt.wetBulbC)} • Td: ${formatTempCompact(selPt.dewPointC)}`;
      $('diurnalWindowWind').textContent = `${formatWind(selPt.windMs, selPt.windMph)} (пор. ${formatWind(selPt.gustMs)}) ${selPt.windDirShort || ''}`;
      $('diurnalWindowPressure').textContent = pPair.has ? `Давл.: ${pPair.mmText} (${pPair.label})` : 'Давл.: — (нет данных)';
      const condition = selPt.weather?.ru ? ` • ${selPt.weather.ru}` : '';
      $('diurnalWindowPrecip').textContent = formatPrecip(selPt.precipMm, selPt.precipProb, phaseRu) + condition;
      $('diurnalWindowSoil').textContent = `Почва 0 см: ${formatSoilCompact(selPt.soil0C, selPt.soilEstimated ?? day.dataQuality?.soilEstimatedByDepth?.soil0C ?? day.dataQuality?.soilEstimated)}`;
    } else {
      $('selectedHourTitle').textContent = hours.length ? `Нет данных на ${hourRangeLabel(state.selectedHourSlot)}` : 'Диапазон суток:';
      $('selectedHourTemp').textContent = `За сутки ${formatTemp(day.minC, day.minF)} .. ${formatTemp(day.maxC, day.maxF)}`;
      $('selectedHourWetBulb').textContent = 'Без почасовой сетки';
      $('diurnalWindowWind').textContent = `${formatWind(day.windMs, day.windMph)} ${day.windDirShort || ''}`;
      $('diurnalWindowPressure').textContent = `Давл.: ${getPressurePair(day).mmText}`;
      $('diurnalWindowPrecip').textContent = '—';
      $('diurnalWindowSoil').textContent = `Почва 0 см: ${formatSoilCompact(day.soil0C, day.dataQuality?.soilEstimated)}`;
    }
  }

  function revealSelectedHour(focus = false) {
    const chart = $('diurnalChartContainer');
    const node = chart.querySelector(`[data-hour="${state.selectedHourSlot}"][tabindex]`);
    if (!node) return;
    const wrap = chart.closest('.chart-scroll-wrap');
    const region = wrap.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    if (rect.left < region.left || rect.right > region.right) {
      wrap.scrollTo({ left: wrap.scrollLeft + rect.left - region.left - (wrap.clientWidth - rect.width) / 2, behavior: 'instant' });
    }
    if (focus) {
      node.focus({ preventScroll: true });
      wrap.scrollIntoView({ block: 'center' });
    }
  }

  function renderDayInspector() {
    const days = getSelectedPeriodDays();
    if (!days.length) return;
    let dayIndex = days.findIndex((d) => d.id === state.selectedDayId);
    if (dayIndex === -1) {
      dayIndex = 0;
    }
    const day = days[dayIndex];
    $('inspectorDateBadge').textContent = `${day.dayShort}, ${day.dateStr} (${day.label || day.isoDate})`;
    $('inspectorIndexCounter').textContent = `День ${dayIndex + 1} / ${days.length}`;
    $('sec-hourly').toggleAttribute('data-no-forecast', day.hasForecast === false);
    if (day.hasForecast === false) {
      $('inspectorTitle').textContent = 'Нет прогноза';
      $('inspectorRiskBadges').replaceChildren();
      $('diurnalChartContainer').replaceChildren();
      return;
    }
    const deltaPressure = state.pressureMode === 'msl' ? day.deltaMslP24hMm : day.deltaP24hMm;
    const allDays = getAllDays();
    const globalIdx = allDays.findIndex((d) => d.id === day.id);
    const prevDays = previousDays(allDays, globalIdx);
    const ops = computeFieldOpsMetrics(day, prevDays);

    const archiveLabels = {open_meteo_recent_best_match:'Оперативный архив Open-Meteo Best Match',
      open_meteo_archive_best_match:'Исторический архив Open-Meteo Best Match'};
    const source = day.retainedAtIso ? 'Прежний прогноз · ' + (day.retainedSource || 'Источник не указан') :
      day.archiveSource === 'history' ? (archiveLabels[day.archiveProvider] || 'Архив · модель не указана') :
      day.isArchive ? 'Ретроспективный модельный прогноз' : state.dataset.sourceLabel;
    const when = day.retainedAtIso || day.archiveReceivedAtIso || state.dataset.receivedAtIso;
    const evidence = [source, when ? snapshotTimeText({receivedAtIso:when}) : '',
      day.archiveStale ? 'Устаревший кэш' : day.archiveFromCache ? 'Из кэша' : '',
      day.zone === 'subseasonal' ? 'Дальний горизонт · тенденция для территории, локальная точность не подтверждена' : ''];
    $('daySourceNote').textContent = evidence.filter(Boolean).join(' · ');
    $('daySourceNote').hidden = !evidence.some(Boolean);
    const zMeta = getZoneMeta(day);
    const zBadge = $('inspectorZoneBadge');
    zBadge.className = `zone-pill ${zMeta.cls}`;
    zBadge.textContent = zMeta.label;

    $('inspectorTitle').textContent = `${day.dayCond || '—'}${day.dayConditionIsDaily ? '' : ' днём'} • ${day.nextNightCond || '—'} ночью`;

    // Risk Badges
    const badges = [];
    if (day.minC < 0) {
      badges.push(`<span class="badge-mono text-cyan-300">❄️ Заморозок ${formatTempCompact(day.minC, day.minF)}</span>`);
    }
    if (ops.frostCrossZero) {
      badges.push('<span class="badge-mono text-amber-300">⚠️ Переход 0°C</span>');
    }
    if (ops.roadRisk.level === 'high' || ops.roadRisk.level === 'severe') {
      badges.push(`<span class="badge-mono text-rose-300">🛣️ ${escapeHtml(ops.roadRisk.labelRu)}</span>`);
    }
    if (day.inversion?.active) {
      badges.push(`<span class="badge-mono text-purple-300">🌫️ Инверсия −${num(day.inversion.deltaC).toFixed(1)}°</span>`);
    }
    if (day.dataQuality?.soilEstimated && !day.isArchive && day.zone !== 'subseasonal') {
      badges.push('<span class="badge-mono text-amber-300">≈ Почва: оценка</span>');
    }
    if (Math.abs(deltaPressure ?? 0) >= 6) {
      badges.push(`<span class="badge-mono text-rose-300">📉 Скачок ΔP ${formatSignedInt(deltaPressure)}</span>`);
    }
    $('inspectorRiskBadges').innerHTML = badges.join('');

    // Diurnal Chart & Honesty Notice
    const honestyEl = $('diurnalHonestyNotice');
    if (honestyEl) {
      if (Number.isFinite(day.precipMm) && !day.hours?.some(h => Number.isFinite(h.precipMm))) {
        const rangeNote = day.zone === 'subseasonal' ? 'Температура по ансамблю. ' : '';
        honestyEl.textContent = `${rangeNote}${formatPrecip(day.precipMm)} за сутки. Распределение осадков по часам неизвестно.`;
        honestyEl.classList.remove('hidden');
      } else if (isClimatologyOnlyDay(day)) {
        honestyEl.textContent = 'Ансамбли не покрывают эту дату: показана сезонная оценка, это не прогноз';
        honestyEl.classList.remove('hidden');
      } else if (day.zone === 'subseasonal') {
        honestyEl.textContent = `17–35 дн. · ${temperatureRangeLabel(day)}`;
        honestyEl.classList.remove('hidden');
      } else {
        honestyEl.classList.add('hidden');
      }
    }
    drawHourlyWindow(day);

    // Advisory banner (only shown when real meteorological hazards exist for this day)
    const advisoryEl = $('inspectorFrostAdvisory');
    const advisoryTextEl = $('inspectorAdvisoryText');
    if (advisoryEl && advisoryTextEl) {
      const hazards = [];
      if (['moderate', 'high', 'severe'].includes(ops.roadRisk.level)) {
        hazards.push(`Дорога: ${ops.roadRisk.labelRu}`);
      }
      if (ops.frostCrossZero) {
        hazards.push('Переход температуры через 0°C');
      }
      if (day.inversion?.active) {
        hazards.push(`Котловинная инверсия (−${num(day.inversion.deltaC).toFixed(1)}°C)`);
      }
      if (Math.abs(deltaPressure ?? 0) >= 6) {
        hazards.push(`Резкий скачок давления (${formatSignedInt(deltaPressure)})`);
      }

      if (!hazards.length) {
        advisoryEl.classList.add('hidden');
        advisoryTextEl.textContent = '';
      } else {
        const severityCls =
          ops.roadRisk.level === 'severe'
            ? 'advisory-banner--severe'
            : ops.roadRisk.level === 'high' || Math.abs(deltaPressure ?? 0) >= 8
            ? 'advisory-banner--high'
            : 'advisory-banner--moderate';
        advisoryEl.className = `advisory-banner ${severityCls}`;
        advisoryTextEl.textContent = `${hazards.join(' • ')} — учтите при планировании выезда и наружных работ.`;
      }
    }
    const roadArea = `Абан • ${day.dateStr || day.isoDate} • по модели`;
    if ($('opsSectionDateBadge')) {
      $('opsSectionDateBadge').textContent = `${day.dayShort}, ${day.dateStr}`;
    }

    // Switch the label as well as the value if the calendar high is all we have.
    const shift = computeDayWindowStats(day, 'day_shift');
    const full = shift.temperatureHours === shift.expectedHours;
    const high = full ? shift.maxC : day.maxC;
    const highF = full ? cToF(shift.maxC) : day.maxF;
    $('dayIntervalTitle').textContent = full ? 'Дневная смена · 08–20 ч' : 'Максимум за сутки';
    $('shiftCoverage').hidden = full;
    $('shiftCoverage').textContent = full ? '' : 'Для смены 08–20 ч есть данные за ' +
      shift.temperatureHours + ' из 12 ч.';
    $('inspectorDayIcon').innerHTML = getWeatherSvg(day.iconType || 'partly-sunny', 'w-11 h-11');
    $('inspectorDayTemp').textContent = formatTemp(high, highF, state.unit === 'dual');
    $('inspectorDayTempSub').textContent = formatTempSecondary(high, highF);
    $('inspectorDayCond').textContent = day.dayCond || '—';
    $('inspectorAstroSummary').textContent = day.astronomy
      ? `Восход ${day.astronomy.sunriseStr} • Закат ${day.astronomy.sunsetStr} • День ${day.astronomy.daylightHours} ч`
      : 'Астрономия п. Абан';
    $('inspectorDayPrecip').textContent = formatShiftPrecip(day.dayShiftPrecip);
    $('inspectorDailyPrecip').textContent = formatPrecip(day.precipMm);

    // Night Card (Explicitly Next-Night 20–08h!)
    const nMinC = day.nextNightStats?.minC ?? null;
    const nMinF = cToF(nMinC);
    const nCond = day.nextNightCond || '—';
    const nWindMs = day.nextNightStats?.avgWindMs;
    const nWindDir = day.nextNightWindDirShort || '—';

    $('inspectorNightIcon').innerHTML = getWeatherSvg(day.nextNightIconType || 'unknown', 'w-11 h-11');
    $('inspectorNightTemp').textContent = formatTemp(nMinC, nMinF, state.unit === 'dual');
    $('inspectorNightTempSub').textContent = formatTempSecondary(nMinC, nMinF);
    $('inspectorNightCond').textContent = (day.nextNightSource === 'estimate' ? '≈ ' : '') + nCond;
    $('inspectorNightNote').textContent = nMinC === null ? 'Нет полного прогноза на ночь 20:00–08:00' : `Ветер 20–08ч: ${formatWind(nWindMs)} ${nWindDir || ''} • Охл. до ${formatTempCompact(nMinC)}`;
    $('inspectorNightPrecip').textContent = formatShiftPrecip(day.nextNightPrecip);

    // Vector Wind Compass
    // No direction for far-range trend days (ensembles give speed only): show «—», hide the arrow
    const windDeg = toFiniteNumber(day.windDeg);
    const hasWindDir = windDeg !== null;
    $('inspectorWindDirCode').textContent = hasWindDir ? `${day.windDirShort || '—'} (${Math.round(windDeg)}°)` : '—';
    const arrowEl = $('compassArrowGroup');
    if (arrowEl) {
      arrowEl.setAttribute('transform', `rotate(${hasWindDir ? windDeg : 0}, 70, 70)`);
      arrowEl.setAttribute('opacity', hasWindDir ? '1' : '0');
    }
    $('inspectorWindSpeed').textContent = formatWind(day.windMs, day.windMph);
    $('inspectorWindGusts').textContent = `Порывы до: ${formatWind(day.gustMs, day.gustMph)}`;
    $('inspectorWindName').textContent = hasWindDir
      ? `${day.windDirFull || '—'} поток`
      : 'Направление: нет данных на этом горизонте';

    // 4 Aban Field Operational Cards
    $('opsRoadCard').className = `ops-card ops-card--${ops.roadRisk.level}`;
    $('opsRoadLabel').textContent = ops.roadRisk.labelRu;
    $('opsRoadDetail').textContent = ops.roadRisk.level === 'unknown'
      ? ops.roadRisk.detailRu
      : `${roadArea}. ${ops.roadRisk.detailRu}`;

    $('opsDieselGrade').textContent = ops.diesel.cutoffC === null ? ops.diesel.grade : `${ops.diesel.grade} (ПТФ ${ops.diesel.cutoffC}°C)`;
    $('opsDieselDetail').textContent = ops.diesel.noteRu;

    // Ground card: an air-temperature heuristic must not pose as a measured freeze depth
    const soilEst = Boolean(day.dataQuality?.soilEstimated);
    $('opsGroundLabel').textContent = soilEst ? `≈ ${ops.ground.labelRu} — оценка` : ops.ground.labelRu;
    $('opsGroundDetail').textContent = `${soilEst ? 'Знаком ≈ отмечены расчётные значения почвы. ' : ''}${ops.ground.detailRu} [0/6/18/54см: ${formatSoilCompact(day.soil0C, day.dataQuality?.soilEstimatedByDepth?.soil0C ?? soilEst)} / ${formatSoilCompact(day.soil6C, day.dataQuality?.soilEstimatedByDepth?.soil6C ?? soilEst)} / ${formatSoilCompact(day.soil18C, day.dataQuality?.soilEstimatedByDepth?.soil18C ?? soilEst)} / ${formatSoilCompact(day.soil54C, day.dataQuality?.soilEstimatedByDepth?.soil54C ?? soilEst)}]`;

    const pPair = getPressurePair(day);
    $('opsInversionLabel').textContent = day.inversion?.active
      ? `Активна (−${num(day.inversion.deltaC).toFixed(1)}°C • низины ${formatTempCompact(day.inversion.valleyMinC)})`
      : pPair.has
      ? `Инверсия слабая • ${pPair.mmText}`
      : 'Инверсия слабая';
    $('opsInversionDetail').textContent = pPair.has
      ? `${day.inversion?.noteRu || '—'} • Давл. ${pPair.mmText} (Δ24ч: ${formatSignedInt(deltaPressure)})`
      : `${day.inversion?.noteRu || '—'} • Давление: нет данных на этом горизонте`;
  }

  return { renderDayInspector, selectedWindow, revealSelectedHour, drawHourlyWindow };
}
