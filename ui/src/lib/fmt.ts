export const fmtNum = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined || !Number.isFinite(v) ? null : v.toFixed(digits);

export const money = (v: number | null | undefined) =>
  v === null || v === undefined ? null : v.toLocaleString(undefined, { style: 'currency', currency: 'USD' });

export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export const fmtDateTime = (iso: string) => `${fmtDate(iso)} ${fmtTime(iso)}`;

export function fmtDuration(s: number) {
  // Past two days a stay reads in days ("12 d 0 h"), not "288 h 43 min".
  if (s >= 48 * 3600) { const d = Math.floor(s / 86_400); return `${d} d ${Math.round((s % 86_400) / 3600)} h`; }
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}

/** "5:08 AM – 5:52 AM", with the arrival's date when the span crosses a day (else a 12-day stay reads as 44 minutes). */
export function fmtSpan(from: string, to: string | null, open = ''): string {
  const sameDay = new Date(from).toDateString() === (to ? new Date(to) : new Date()).toDateString();
  const start = sameDay ? fmtTime(from) : fmtDateTime(from);
  // Across days the end carries its date too: "Dec 21 5:08 AM – 5:52 AM" read as a 44-minute stop.
  return `${start}${to ? ` – ${sameDay ? fmtTime(to) : fmtDateTime(to)}` : open}`;
}

/** ISO -> value for <input type="datetime-local"> in local time. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export const wazeUrl = (lat: number, lon: number) => `https://waze.com/ul?ll=${lat.toFixed(6)},${lon.toFixed(6)}&navigate=yes`;
