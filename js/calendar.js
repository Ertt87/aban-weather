import { ABAN_COORDS } from './station.js';
import { localParts, weatherTimeMs } from './precipitation.js';

const RU_WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const RU_MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

function parseIsoDateUtc(isoDate) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || ''));
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function addDaysIso(isoDate, deltaDays) {
    const ms = parseIsoDateUtc(isoDate);
    if (ms === null) return isoDate;
    return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
}

export function diffDaysIso(isoA, isoB) {
    const a = parseIsoDateUtc(isoA);
    const b = parseIsoDateUtc(isoB);
    if (a === null || b === null) return 0;
    return Math.round((a - b) / 86400000);
}

export function formatDateMeta(isoDate) {
    const ms = parseIsoDateUtc(isoDate);
    if (ms === null) return { dayShort: '—', dateStr: isoDate, year: 2026, isWeekend: false };
    const dt = new Date(ms);
    const dow = dt.getUTCDay();
    return {
        dayShort: RU_WEEKDAYS[dow],
        dateStr: `${dt.getUTCDate()} ${RU_MONTHS[dt.getUTCMonth()]}`,
        year: dt.getUTCFullYear(),
        isWeekend: dow === 0 || dow === 6
    };
}
export function utcIsoToAbanParts(value) {
    const ms = weatherTimeMs(value);
    return Number.isFinite(ms) ? localParts(ms) : null;
}

export function formatAbanTimestamp(isoOrNow) {
    const ms = isoOrNow ? Date.parse(isoOrNow) : Date.now();
    const safeMs = Number.isFinite(ms) ? ms : Date.now();
    const local = new Date(safeMs + ABAN_COORDS.utcOffsetHours * 3600000);
    const dd = String(local.getUTCDate()).padStart(2, '0');
    const mon = RU_MONTHS[local.getUTCMonth()];
    const hh = String(local.getUTCHours()).padStart(2, '0');
    const mm = String(local.getUTCMinutes()).padStart(2, '0');
    return {
        isoDate: local.toISOString().slice(0, 10),
        hour: local.getUTCHours(),
        label: `${dd} ${mon}, ${hh}:${mm} (UTC+7)`
    };
}
