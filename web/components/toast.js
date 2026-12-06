// Toast notifications. Click a toast to dismiss it early.

import { escapeHtml } from '../core/dom.js';

function container() {
  let el = document.getElementById('toast-container');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast-container';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  return el;
}

export function toast(message, type = 'info', timeout = 4000) {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = '<span class="toast-msg">' + escapeHtml(message) + '</span>';

  let timer = null;
  const remove = () => {
    clearTimeout(timer);
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 180);
  };

  el.addEventListener('click', remove);
  container().appendChild(el);
  if (timeout > 0) timer = setTimeout(remove, timeout);
  return remove;
}

export const notify = {
  success: (message) => toast(message, 'success'),
  error: (message) => toast(message, 'danger', 6000),
  warning: (message) => toast(message, 'warning'),
  info: (message) => toast(message, 'info'),
};