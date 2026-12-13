import { $, escapeHtml, PRECIP_PHASE_LABELS } from './display.js';
import { getWeatherSvg } from './charts.js';
import { getAbanNowParts, getAbanClimatology } from './station.js';
import { toFiniteNumber } from './physics.js';
import { abanTimeText, upcomingForecastHours } from './snapshot.js';

export function hasCurrentWeather(cur) {
  return cur && (cur.hasMeasurements !== false || cur.origin === 'hourly') && (
    Boolean(cur.condRu) || ['tempC', 'humidity', 'windMs', 'gustMs', 'precipMm', 'cloudCoverPct',
      'pressureStationMm', 'pressureMslMm', 'snowDepthCm', 'dewPointC', 'uv', 'feelsC', 'wetBulbC', 'soil0C']
      .some(key => toFiniteNumber(cur[key]) !== null)
  );
}

export function createCurrentView({ state, getAllDays, getTodayDay, format }) {
  const { formatWind, formatTemp, formatTempCompact, formatTempSecondary, formatSoilCompact,
    formatPrecip, formatSnowCm, formatSignedInt, getPressurePair } = format;

  function renderCurrentConditions() {
    const ds = state.dataset;
    const demo = ds.sourceType === 'reference_wn3';
    const cur = demo ? {} : ds.current || {};
    const cp = demo ? {} : ds.controlPoint || {};
    const aq = ds.airQuality || {};
    const today = getTodayDay();

    const estimateMs = Date.parse(cur.estimateAtIso || ds.receivedAtIso);
    const reading = Number.isFinite(estimateMs) ? getAbanNowParts(estimateMs) : null;
    const previousDate = reading && (reading.isoDate !== state.clock.isoDate || reading.hour !== state.clock.hour);
    const isSnapshot = ds.sourceType !== 'reference_wn3' && (state.snapshotOrigin !== 'live' || previousDate);
    $('currentSummaryTitle').textContent = isSnapshot ? 'Оценка погоды из снимка' : 'Сейчас в п. Абан';
    $('currentObsTimeBadge').textContent = ds.sourceType === 'reference_wn3'
      ? 'Сезонный пример для Абана'
      : ds.current?.obsTimeLabel || (Number.isFinite(Date.parse(ds.receivedAtIso)) ? abanTimeText(Date.parse(ds.receivedAtIso)) : ds.syncedAt || 'Время оценки неизвестно');
    const hasCurrent = ds.sourceType !== 'reference_wn3' && hasCurrentWeather(cur);
    $('currentExtras').hidden = !hasCurrent && aq.aqi == null && aq.pm25 == null;
    $('currentExtras').firstElementChild.hidden = !hasCurrent;
    $('currentSummaryBody').hidden = !hasCurrent;
    if (!hasCurrent) {
      $('currentObsTimeBadge').textContent = 'Нет данных о текущей погоде' +
        (isSnapshot && cur.obsTimeLabel ? ' · ' + cur.obsTimeLabel : '');
    } else if (cur.origin === 'hourly' && !isSnapshot) {
      $('currentSummaryTitle').textContent = 'Прогноз на текущий час';
    }
    $('readingIndicator').hidden = !hasCurrent;
    $('emptyActions').hidden = !demo || state.isLoading;
    $('retryFromEmpty').textContent = state.sourceMode === 'offline_cache' ? 'Включить сеть' : 'Повторить';
    $('shiftPanel').hidden = demo;
    $('sec-upcoming').hidden = demo;
    $('sec-now').classList.toggle('waiting-for-data', demo);
    $('currentEmpty').hidden = hasCurrent;
    const normal = $('seasonalExample');
    normal.hidden = !demo || state.isLoading;
    if (!normal.hidden) {
      const climate = getAbanClimatology(state.clock.isoDate);
      normal.textContent = 'Сезонная оценка для Абана · ' + formatTempCompact(climate.climMinC) +
        ' … ' + formatTempCompact(climate.climMaxC) + '. Прогноз пока недоступен.';
    }
    $('currentEmpty').textContent = state.isLoading ? 'Загружаем прогноз…' :
      today?.hasForecast ? 'Есть суточный прогноз. Почасовых показаний сейчас нет.' :
      state.sourceMode === 'offline_cache' ? 'Кэш пуст. Откройте JSON-файл или выберите сетевой источник.' :
      'Проверьте подключение или откройте сохранённый снимок.';
    $('currentWeatherIcon').innerHTML = cur.iconType ? getWeatherSvg(cur.iconType, 'w-14 h-14') : '';

    $('currentTempDisplay').textContent = formatTemp(cur.tempC, cur.tempF, state.unit === 'dual');
    $('currentTempSecondary').textContent = state.unit === 'dual' || cur.tempC == null ? '' : `(${formatTempSecondary(cur.tempC, cur.tempF)})`;
    $('currentCondText').textContent = cur.condRu || '—';
    $('currentFeelsDisplay').textContent = formatTemp(cur.feelsC, cur.feelsF, true);
    $('currentWetBulbDisplay').textContent = formatTemp(cur.wetBulbC, null, false);

    $('currentWindDirTag').textContent =
      toFiniteNumber(cur.windDeg) !== null ? `${Math.round(cur.windDeg)}° ${cur.windDirShort || '—'}` : '—';
    $('currentWindDisplay').textContent = formatWind(cur.windMs, cur.windMph);
    $('currentGustSub').textContent = `Порывы ${formatWind(cur.gustMs, cur.gustMph)}`;

    const phaseRu = cur.iconType === 'freezing-rain' ? 'Гололёд' : PRECIP_PHASE_LABELS[cur.precipPhase] || cur.precipPhase || '—';
    $('currentPrecipPhaseTag').textContent = phaseRu;
    $('currentPrecipPeriod').textContent = cur.precipPeriodLabel || 'Осадки и снег';
    $('currentPrecipProbDisplay').textContent = formatPrecip(cur.precipMm, cur.precipProb);
    $('currentSnowDepthDisplay').textContent = cur.snowEstimated
      ? `Покров: ${formatSnowCm(cur.snowDepthCm, true)} см (сезонная оценка)`
      : `Покров: ${formatSnowCm(cur.snowDepthCm)} см`;

    $('currentHumidityDisplay').textContent = cur.humidity == null ? '—' : (cur.humidityEstimated ? '≈' : '') + `${cur.humidity}%`;
    $('currentHumidityBar').style.width = `${Math.min(100, Math.max(0, Number(cur.humidity ?? 0)))}%`;
    $('currentDewPointDisplay').textContent = `Td: ${formatTempCompact(cur.dewPointC)}`;
    $('currentCloudDisplay').textContent = `Облачность: ${cur.cloudCoverPct == null ? '—' : (cur.cloudEstimated ? '≈' : '') + cur.cloudCoverPct + '%'}`;

    const pPair = getPressurePair(cur);
    $('currentPressureRefLabel').textContent = `Давление (${pPair.label})`;
    $('currentPressureDisplay').textContent = pPair.has ? pPair.mmText : '—';
    $('pressureHpa').textContent = pPair.has ? pPair.hpaText : '';
    $('currentUvTag').textContent = `УФ: ${cur.uv ?? '—'}`;

    const dp3 = toFiniteNumber(state.pressureMode === 'msl' ? cur.deltaMslP3hMm : cur.deltaP3hMm);
    const dp24 = toFiniteNumber(state.pressureMode === 'msl' ? cur.deltaMslP24hMm : cur.deltaP24hMm);
    const dpEl = $('currentDeltaPBadge');
    dpEl.textContent = `ΔP3ч: ${formatSignedInt(dp3)} • ΔP24ч: ${formatSignedInt(dp24)}`;
    dpEl.className =
      Math.abs(dp24 ?? 0) >= 6 || Math.abs(dp3 ?? 0) >= 3
        ? 'metric-box__sub text-rose-400 font-bold'
        : 'metric-box__sub text-slate-400';

    // 4-layer soil preview
    const soilEst = Boolean(cur.soilEstimated);
    $('currentSoil0').textContent = formatSoilCompact(cur.soil0C, cur?.soilEstimatedByDepth?.soil0C ?? soilEst);
    $('currentSoil6').textContent = formatSoilCompact(cur.soil6C, cur?.soilEstimatedByDepth?.soil6C ?? soilEst);
    $('currentSoil18').textContent = formatSoilCompact(cur.soil18C, cur?.soilEstimatedByDepth?.soil18C ?? soilEst);
    $('currentSoil54').textContent = formatSoilCompact(cur.soil54C, cur?.soilEstimatedByDepth?.soil54C ?? soilEst);

    // Honesty note: say out loud when soil / snow are estimates rather than model output
    const qualityEl = $('currentDataQualityNote');
    if (qualityEl) {
      const companionStatus = ds.channels?.openMeteoCompanion?.status;
      const parts = [];
      if (soilEst) parts.push('часть данных почвы рассчитана');
      if (cur.snowEstimated) parts.push('снег — сезонная оценка');
      if (parts.length) {
        const reason =
          companionStatus === 'pending'
            ? 'канал почвы/снега ещё загружается'
            : companionStatus === 'error'
            ? 'канал почвы/снега недоступен'
            : 'нет данных модели';
        qualityEl.textContent = `≈ ${parts.join(', ')} (${reason})`;
        qualityEl.classList.remove('hidden');
      } else {
        qualityEl.textContent = '';
        qualityEl.classList.add('hidden');
      }
    }

    // Air quality badge
    const aqiEl = $('currentAqiBadge');
    const aqiVal = aq?.aqi !== null && aq?.aqi !== undefined ? aq.aqi : '—';
    const pmVal = aq?.pm25 !== null && aq?.pm25 !== undefined ? `${aq.pm25} мкг/м³` : '—';
    const hasAirQuality = aq.aqi != null || aq.pm25 != null;
    aqiEl.textContent = hasAirQuality ? `AQI ${aqiVal} • PM2.5 ${pmVal} (${aq.statusRu || 'н/д'})` : 'Нет данных о качестве воздуха';
    aqiEl.className =
      aq?.smogRisk === 'high'
        ? 'font-bold text-rose-400'
        : aq?.smogRisk === 'moderate'
        ? 'font-bold text-amber-300'
        : aq.aqi == null ? 'font-bold text-slate-400' : 'font-bold text-emerald-300';

    // Astronomy (Sunrise/Sunset/Daylight)
    if (today?.astronomy?.sunriseStr && today.astronomy.sunsetStr && today.astronomy.daylightHours != null) {
      $('currentAstroText').textContent = `${today.astronomy.sunriseStr}–${today.astronomy.sunsetStr} (${today.astronomy.daylightHours} ч)`;
    } else {
      $('currentAstroText').textContent = '—';
    }

    // Dynamic Control Milestone (+3h & nearest 08:00/20:00 shift anchor)
    $('controlPointTitle').textContent = isSnapshot ? 'Прогноз из снимка' : 'Ближайшая смена';
    $('controlTargetBadge').textContent = String(cp.targetLabel || '').replace(/^Смена /, '') || '—';
    $('controlCondBadge').textContent = cp.tempC == null ? 'Нет почасовых данных' : cp.condRu || '—';
    $('controlCondBadge').hidden = cp.tempC != null;
    $('controlDetails').hidden = cp.tempC == null;
    $('controlTrend').hidden = cp.next3hTempC == null;
    $('controlIcon').innerHTML = cp.tempC == null ? '' : getWeatherSvg(cp.iconType || 'partly-sunny', 'w-9 h-9');
    $('controlTemp').textContent = formatTemp(cp.tempC, cp.tempF, state.unit === 'dual');
    $('controlFeels').textContent = `Ощущ. ${formatTemp(cp.feelsC)}`;
    $('controlCondDesc').textContent = cp.condRu || '—';
    $('controlPrecip').textContent = formatPrecip(null, cp.precipProb);
    $('controlWind').textContent = `${formatWind(cp.windMs, cp.windMph)} ${cp.windDirShort || ''}`;
    $('controlSoil0').textContent = formatSoilCompact(cp.soil0C, cp.soilEstimated ?? soilEst);

    $('controlNext3hLabel').textContent = isSnapshot ? 'Через 3 ч от времени снимка' : cp.next3hLabel || 'Через 3 ч';
    $('controlNext3hTemp').textContent = formatTemp(cp.next3hTempC, null, state.unit === 'dual');
    const diff3h = Number.isFinite(cp.next3hTempC) && Number.isFinite(cur.tempC) ? cp.next3hTempC - cur.tempC : null;
    $('controlNext3hDetails').textContent =
      cp.next3hTempC == null ? 'Нет прогноза' : diff3h === null ? 'Нет текущей температуры для сравнения' : Math.abs(diff3h) < 0.3 ? 'Без резкого сдвига' : `Тренд ${diff3h > 0 ? '+' : ''}${diff3h.toFixed(1)}°C`;

    // Today extremes
    if (today) {
      $('todayExtremesLabel').textContent = today.hasForecast === false ? `Сегодня (${today.dateStr}) · нет прогноза` : `Сегодня (${today.dateStr}):`;
      $('todayMinBadge').textContent = formatTemp(today.minC, today.minF);
      $('todayMaxBadge').textContent = formatTemp(today.maxC, today.maxF);
    }
  }

  // Plot only a contiguous, measured or modelled series. No interpolated points.
  function renderHourTrend(slots) {
    const target = $('hourTrend');
    target.hidden = slots.length !== 6 || slots.some(h => !Number.isFinite(h.tempC));
    if (target.hidden) return;
    const values = slots.map(h => h.tempC);
    const min = Math.min(...values);
    const delta = Math.max(...values) - min;
    const points = values.map((v, i) => [31 + 68 * i, 50 - (v - min - delta/2) * 32 / Math.max(2, delta)]);
    const path = points.map(p => p.join(',')).join(' ');
    const line = '<polyline points="' + path + '" fill="none" stroke="#67dafa" stroke-width="2" stroke-linejoin="round"/>';
    const marks = points.map(([x,y],i) => {
      const hour = String(slots[i].hour).padStart(2, '0') + ':00';
      return '<circle cx="' + x + '" cy="' + y + '" r="3.4" stroke="#83e7ff" stroke-width="2" fill="#10364f"/>' +
        '<text x="' + x + '" y="' + (y-12) + '">' + formatTempCompact(values[i]) + '</text>' +
        '<text x="' + x + '" y="90" fill="#a5c0d7">' + hour + '</text>';
    }).join('');
    target.innerHTML = '<svg viewBox="0 0 402 100" aria-hidden="true" text-anchor="middle" fill="#e5f5ff">' +
      '<defs><linearGradient id="trendFill" x2="0" y2="1"><stop stop-color="#28bdec" stop-opacity=".28"/>' +
      '<stop offset="1" stop-color="#28bdec" stop-opacity=".01"/></linearGradient></defs>' +
      '<polygon points="31,76 ' + path + ' 371,76" fill="url(#trendFill)"/>' + line + marks + '</svg>';
  }

  function renderUpcomingHours() {
    const slots = upcomingForecastHours(getAllDays(), state.clock);
    renderHourTrend(slots);
    $('upcomingHours').innerHTML = slots.map(slot => {
      const time = String(slot.hour).padStart(2, '0') + ':00';
      const isActive = state.selectedDayId === `day_${slot.isoDate}` && state.selectedHourSlot === slot.hour;
      const iconSvg = slot.iconType ? getWeatherSvg(slot.iconType, 'w-7 h-7') : '';
      const windText = toFiniteNumber(slot.windMs) !== null ? ` · ветер ${formatWind(slot.windMs)}` : '';
      return `<button type="button" class="upcoming-hour${isActive ? ' is-active' : ''}" data-forecast-date="${slot.isoDate}" data-forecast-hour="${slot.hour}"${isActive ? ' aria-current="true"' : ''}
        aria-label="${slot.label} ${time}, ${formatTemp(slot.tempC)}, осадки ${formatPrecip(slot.precipMm, slot.precipProb)}. Открыть суточный график">
        <div class="upcoming-hour__head">
          <span>${slot.label} ${time}</span>
          ${iconSvg}
        </div>
        <strong class="upcoming-hour__temp">${formatTemp(slot.tempC)}</strong>
        <span class="upcoming-hour__meta">${escapeHtml(formatPrecip(slot.precipMm, slot.precipProb))}${escapeHtml(windText)}</span>
        ${slot.condition ? `<span class="hour-condition text-slate-300">${escapeHtml(slot.condition)}</span>` : ''}
      </button>`;
    }).join('') || '<span class="text-xs font-mono text-slate-400">На ближайшие 6 часов почасовых данных нет</span>';
  }

  return { renderCurrentConditions, renderUpcomingHours };
}
