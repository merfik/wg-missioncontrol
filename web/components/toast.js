// Toast notifications.
import { escapeHtml } from '../util.js';

function container() {
  let el = document.getElementById('toast-container');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast-container';
    document.body.appendChild(el);
  }
  return el;
}

export function toast(message, type = 'info', timeout = 4000) {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = '<span class="toast-msg">' + escapeHtml(message) + '</span>';
  container().appendChild(el);
  const remove = () => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 180);
  };
  if (timeout > 0) setTimeout(remove, timeout);
  return remove;
}

export const notify = {
  success: (m) => toast(m, 'success'),
  error: (m) => toast(m, 'danger', 6000),
  warning: (m) => toast(m, 'warning'),
  info: (m) => toast(m, 'info'),
};