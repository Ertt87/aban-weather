import { hpaToMmHg, toFiniteNumber } from './physics.js';
export const PRECIP_PHASE_LABELS = {
  dry: 'Сухо',
  rain: 'Дождь',
  sleet: 'Мокрый снег',
  freezing_rain: 'Гололёд',
  snow: 'Снег',
};

export const ZONE_BADGE_META = {
  archive: { short: 'Арх', label: 'Архив', cls: 'zone-pill--archive' },
  deterministic: { short: '1–10 дн.', label: 'Прогноз на 1–10 дней', cls: 'zone-pill--deterministic' },
  extended_ensemble: { short: '11–16 дн.', label: 'Прогноз на 11–16 дней', cls: 'zone-pill--extended_ensemble' },
  subseasonal: { short: 'Тренд', label: 'Тренд 17–35д', cls: 'zone-pill--subseasonal' },
  // Far-range day that no ensemble covers: the numbers are a seasonal estimate, not a forecast
  climatology: { short: 'Оценка', label: 'Сезонная оценка', cls: 'zone-pill--subseasonal' },
};

export function isClimatologyOnlyDay(day) {
  return day?.zone === 'subseasonal' && day.hasForecast !== true && day.dataQuality?.ensembleBacked === false;
}

export function getZoneMeta(day, fallbackKey = 'deterministic') {
  if (isClimatologyOnlyDay(day)) return ZONE_BADGE_META.climatology;
  return ZONE_BADGE_META[day?.zone] || ZONE_BADGE_META[fallbackKey];
}

export function $(id) {
  return document.getElementById(id);
}

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Coerces a value headed for an HTML template to a finite number. Dataset fields can originate
 * from an imported file or from localStorage, so nothing is interpolated into markup raw.
 */
export function num(val, fallback = 0) {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

// Units can be converted within a level. A measurement at a different height is not a fallback.
export function pressureAt(record, mode) {
  const sea = mode === 'msl';
  const hpa = toFiniteNumber(sea ? record?.pressureMslHpa : record?.pressureStationHpa);
  const mm = toFiniteNumber(sea ? record?.pressureMslMm : record?.pressureStationMm) ?? hpaToMmHg(hpa);
  return {
    mm, hpa, has: mm !== null,
    label: sea ? 'Ур. моря' : '246м',
    mmText: mm === null ? '—' : Math.round(mm) + ' мм',
    hpaText: hpa === null ? '—' : Math.round(hpa) + ' гПа'
  };
}
