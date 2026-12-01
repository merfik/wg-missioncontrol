// Shared formatting, escaping, and DOM helpers (ES module).

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function shortKey(key, head = 12, tail = 8) {
  const value = String(key || '');
  if (!value) return '—';
  if (value.length <= head + tail + 1) return value;
  return value.slice(0, head) + '…' + value.slice(-tail);
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const value = n / Math.pow(1024, i);
  return (i === 0 ? value.toFixed(0) : value.toFixed(value >= 100 ? 0 : 1)) + ' ' + units[i];
}

export function formatRate(bytesPerSec) {
  return formatBytes(bytesPerSec) + '/s';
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
  if (diff < 60) return diff + 's ago';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  return Math.floor(diff / 86400) + 'd ago';
}

export function formatHandshake(value) {
  if (!value) return 'never';
  const ts = Math.floor(new Date(value.replace(' ', 'T')).getTime() / 1000);
  return formatRelative(ts);
}

export function formatDateTime(unixSeconds) {
  const ts = Number(unixSeconds);
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleString();
}

export function debounce(fn, wait = 200) {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    return true;
  } catch (e) {
    return false;
  }
}

export function downloadText(filename, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function qs(name) {
  return new URLSearchParams(window.location.search).get(name);
}

export function setMetaCsrf(token) {
  const meta = document.querySelector('meta[name="csrf-token"]');
  if (meta && token) meta.setAttribute('content', token);
}

export function getCookie(name) {
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : '';
}