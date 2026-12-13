export function canGroup(days) {
  return days.length > 14 && days.every((d,i) => d.hasForecast !== false && (i === 0 ||
    Date.parse(d.isoDate) - Date.parse(days[i-1].isoDate) === 86400000));
}

// Keep the full range for summaries. Only paint the page containing the selection.
// Blocks start on a pentad boundary and stay fixed while stepping through the days.
export function pageFor(days, dayId, grouped = false) {
  const group = grouped && canGroup(days);
  const size = group ? 100 : 35;
  const index = Math.max(0, days.findIndex(d => d.id === dayId));
  const start = Math.floor(index / size) * size;
  return {
    group, start, size,
    page: start / size, pages: Math.ceil(days.length / size),
    days: days.length > size ? days.slice(start, start + size) : days,
  };
}

export function previousDays(days, index) {
  // Operational metrics have a three-day lookback. Never bridge a gap in the archive.
  const history = [];
  for (let i = index - 1; i >= Math.max(0, index - 3); i--) {
    if (Date.parse(days[i+1].isoDate) - Date.parse(days[i].isoDate) !== 86400000) break;
    history.unshift(days[i]);
  }
  return history;
}
