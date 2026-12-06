// Slide-over drawer with focus trap and Escape-to-close, plus a promise-based
// confirm dialog built on the same shell. Replaces window.confirm so
// destructive actions look and behave like the rest of the product.

import { escapeHtml, focusable } from '../core/dom.js';

let active = null;

export function openDrawer({ title, body = '', footer = '', onMount, onClose, width } = {}) {
  closeDrawer();

  const scrim = document.createElement('div');
  scrim.className = 'drawer-scrim';

  const drawer = document.createElement('div');
  drawer.className = 'drawer';
  if (width) drawer.style.width = width;
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'true');
  drawer.innerHTML =
    '<div class="drawer-header"><div class="drawer-title">' + escapeHtml(title) + '</div>' +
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

  const keyHandler = (event) => {
    if (event.key === 'Escape') {
      close();
      return;
    }
    if (event.key === 'Tab') trapFocus(event, drawer);
  };
  document.addEventListener('keydown', keyHandler);

  active = { scrim, drawer, keyHandler, lastFocus: document.activeElement, onClose };
  const first = focusable(drawer)[0];
  if (first) first.focus();

  if (onMount) onMount(drawer, close);
  return close;
}

export function closeDrawer() {
  if (!active) return;
  const { scrim, drawer, keyHandler, lastFocus, onClose } = active;
  document.removeEventListener('keydown', keyHandler);
  scrim.classList.remove('open');
  drawer.classList.remove('open');
  setTimeout(() => {
    scrim.remove();
    drawer.remove();
  }, 200);
  if (lastFocus && lastFocus.focus) lastFocus.focus();
  active = null;
  if (onClose) onClose();
}

/**
 * Confirmation dialog. Resolves true when confirmed, false when dismissed
 * (scrim click, Escape, or the cancel button).
 */
export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const body = document.createElement('div');
    body.className = 'text-sm';
    body.textContent = message;

    const confirmButton = document.createElement('button');
    confirmButton.className = 'btn btn-primary' + (danger ? ' btn-danger' : '');
    confirmButton.id = 'confirm-ok';
    confirmButton.textContent = confirmLabel;

    const cancelButton = document.createElement('button');
    cancelButton.className = 'btn';
    cancelButton.setAttribute('data-close', '');
    cancelButton.textContent = cancelLabel;

    const footer = document.createElement('div');
    footer.className = 'row gap-2';
    footer.append(cancelButton, confirmButton);

    openDrawer({
      title,
      body,
      footer,
      onClose: () => settle(false),
      onMount: (drawer, close) => {
        confirmButton.addEventListener('click', () => {
          settle(true);
          close();
        });
      },
    });
  });
}

function trapFocus(event, container) {
  const nodes = focusable(container);
  if (!nodes.length) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}