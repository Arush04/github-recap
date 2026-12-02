const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const MONTH_INITIALS = MONTHS.map((month) => month[0]);
export const monthName = (index) => MONTHS[index];
export const count = (value) => value.toLocaleString('en-US');
export const plural = (value, one, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;
export const percent = (value) => {
  const rounded = Math.round(value * 100);
  return rounded === 0 && value > 0 ? '<1%' : `${rounded}%`;
};
export const compact = (value) => (value < 10_000
  ? count(value)
  : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value));

/** "2026-07-01" to "Jul 1". Dates are UTC days, so no Date parsing is needed. */
export function day(iso) {
  const [, month, date] = iso.slice(0, 10).split('-').map(Number);
  return `${MONTHS[month - 1]} ${date}`;
}

export function hour(value) {
  const suffix = value < 12 ? 'am' : 'pm';
  return `${value % 12 || 12} ${suffix}`;
}

export function duration(hours) {
  if (hours < 1 / 60) return plural(Math.max(1, Math.round(hours * 3600)), 'second');
  if (hours < 1) return plural(Math.round(hours * 60), 'minute');
  if (hours < 48) return plural(Math.round(hours), 'hour');
  return plural(Math.round(hours / 24), 'day');
}
