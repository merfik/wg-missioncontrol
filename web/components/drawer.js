// Slide-over drawer with focus trap and Escape-to-close.
import { escapeHtml } from '../util.js';

let active = null;

export function openDrawer({ title, body, footer, onMount }) {
  closeDrawer();
  const scrim = document.createElement('div');
  scrim.className = 'drawer-scrim';
  const drawer = document.createElement('div');
  drawer.className = 'drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'true');
  drawer.innerHTML =
    '<div class="drawer-header"><h3>' + escapeHtml(title) + '</h3>' +
    '<button class="icon-btn" data-close aria-label="Close">✕</button></div>' +
    '<div class="drawer-body"></div>' +
    (footer ? '<div class="drawer-footer"></div>' : '');

  const bodyEl = drawer.querySelector('.drawer-body');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body instanceof Node) bodyEl.appendChild(body);

  if (footer) {
    const footerEl = drawer.querySelector('.drawer-footer');
    if (typeof footer === 'string') footerEl.innerHTML = footer;
    else if (footer instanceof Node) footerEl.appendChild(footer);
  }

  document.body.appendChild(scrim);
  document.body.appendChild(drawer);
  requestAnimationFrame(() => {
    scrim.classList.add('open');
    drawer.classList.add('open');
  });

  const close = () => closeDrawer();
  scrim.addEventListener('click', close);
  drawer.querySelector('[data-close]').addEventListener('click', close);

  const keyHandler = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Tab') trapFocus(e, drawer);
  };
  document.addEventListener('keydown', keyHandler);

  active = { scrim, drawer, keyHandler, lastFocus: document.activeElement };
  const focusable = drawer.querySelector('input, select, textarea, button');
  if (focusable) focusable.focus();

  if (onMount) onMount(drawer, close);
  return close;
}

export function closeDrawer() {
  if (!active) return;
  const { scrim, drawer, keyHandler, lastFocus } = active;
  document.removeEventListener('keydown', keyHandler);
  scrim.classList.remove('open');
  drawer.classList.remove('open');
  setTimeout(() => {
    scrim.remove();
    drawer.remove();
  }, 200);
  if (lastFocus && lastFocus.focus) lastFocus.focus();
  active = null;
}

function trapFocus(e, container) {
  const nodes = container.querySelectorAll(
    'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])'
  );
  if (!nodes.length) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}