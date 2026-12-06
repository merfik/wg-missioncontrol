// Formatting helpers shared by every view. Pure functions; no DOM access.

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const value = n / Math.pow(1024, i);
  const digits = i === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[i]}`;
}

export function formatRate(bytesPerSec) {
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString();
}

export function formatRelative(unixSeconds) {
  const ts = Number(unixSeconds);
  if (!ts || ts <= 0) return 'never';
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 0) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/** Accepts a SQL datetime string ('YYYY-MM-DD HH:MM:SS') or epoch seconds. */
export function formatHandshake(value) {
  if (!value) return 'never';
  if (typeof value === 'number' || /^\d+$/.test(String(value))) return formatRelative(Number(value));
  const ts = Math.floor(new Date(String(value).replace(' ', 'T')).getTime() / 1000);
  if (!Number.isFinite(ts) || ts <= 0) return 'never';
  return formatRelative(ts);
}

export function formatDateTime(unixSeconds) {
  const ts = Number(unixSeconds);
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleString();
}

/** 'aBcD…xYz' style truncation for long keys. */
export function shortKey(key, head = 12, tail = 8) {
  const value = String(key || '');
  if (!value) return '—';
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** Parses a SQL datetime to epoch seconds, or 0. */
export function toEpoch(sqlDateTime) {
  if (!sqlDateTime) return 0;
  const ts = Math.floor(new Date(String(sqlDateTime).replace(' ', 'T')).getTime() / 1000);
  return Number.isFinite(ts) ? ts : 0;
}

export function plural(count, singular, pluralForm = `${singular}s`) {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;
}

/** Copies text via the async clipboard, falling back to false on denial. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    return true;
  } catch (err) {
    return false;
  }
}

/** Triggers a browser download for generated text content. */
export function downloadText(filename, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Reads a query-string parameter from the current page URL. */
export function queryParam(name) {
  return new URLSearchParams(window.location.search).get(name);
}