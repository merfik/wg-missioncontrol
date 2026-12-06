// Form helpers: field builders used inside `html` templates, plus form
// reading, busy-state, and error display. Every field fragment is self
// contained (label + control + optional hint) so views never concatenate
// raw form markup by hand.

import { html, escapeHtml } from '../core/dom.js';

let fieldSeq = 0;

function fieldId(explicit, name) {
  return explicit || `f${++fieldSeq}-${String(name || '').replace(/[^\w-]/g, '')}`;
}

function wrap(label, control, hint, id) {
  return html`
    <div class="field">
      ${label ? html`<label for="${id}">${label}</label>` : ''}
      ${control}
      ${hint ? html`<span class="hint">${hint}</span>` : ''}
    </div>`;
}

export function inputField({
  label,
  name,
  id,
  type = 'text',
  value = '',
  placeholder = '',
  hint = '',
  mono = false,
  required = false,
  autocomplete,
  min,
  max,
  step,
  pattern,
  inputmode,
}) {
  const fieldIdValue = fieldId(id, name);
  const control = html`
    <input class="input${mono ? ' mono' : ''}"
      id="${fieldIdValue}"
      name="${name}"
      type="${type}"
      ${value !== '' && value !== undefined && value !== null ? `value="${escapeHtml(value)}"` : ''}
      ${placeholder ? `placeholder="${escapeHtml(placeholder)}"` : ''}
      ${required ? 'required' : ''}
      ${autocomplete ? `autocomplete="${escapeHtml(autocomplete)}"` : ''}
      ${min !== undefined ? `min="${escapeHtml(String(min))}"` : ''}
      ${max !== undefined ? `max="${escapeHtml(String(max))}"` : ''}
      ${step !== undefined ? `step="${escapeHtml(String(step))}"` : ''}
      ${pattern ? `pattern="${escapeHtml(pattern)}"` : ''}
      ${inputmode ? `inputmode="${escapeHtml(inputmode)}"` : ''}>`;
  return wrap(label, control, hint, fieldIdValue);
}

export function passwordField(options = {}) {
  return inputField({ type: 'password', ...options });
}

export function selectField({
  label,
  name,
  id,
  value = '',
  options = [],
  hint = '',
  required = false,
}) {
  const fieldIdValue = fieldId(id, name);
  const control = html`
    <select class="select" id="${fieldIdValue}" name="${name}" ${required ? 'required' : ''}>
      ${options.map((option) => {
        const opt = typeof option === 'object' && option !== null && !Array.isArray(option)
          ? option
          : { value: option, label: String(option) };
        const selected = String(opt.value) === String(value) ? ' selected' : '';
        return `<option value="${escapeHtml(String(opt.value))}"${selected}>${escapeHtml(String(opt.label))}</option>`;
      })}
    </select>`;
  return wrap(label, control, hint, fieldIdValue);
}

export function textareaField({
  label,
  name,
  id,
  value = '',
  rows = 8,
  placeholder = '',
  hint = '',
  mono = true,
  required = false,
}) {
  const fieldIdValue = fieldId(id, name);
  const control = html`
    <textarea class="input${mono ? ' mono' : ''}"
      id="${fieldIdValue}"
      name="${name}"
      rows="${rows}"
      ${placeholder ? `placeholder="${escapeHtml(placeholder)}"` : ''}
      ${required ? 'required' : ''}>${escapeHtml(value)}</textarea>`;
  return wrap(label, control, hint, fieldIdValue);
}

export function switchField({ label, name, checked = false, hint = '' }) {
  return html`
    <div class="field">
      <label class="switch">
        <input type="checkbox" name="${name}" data-bool ${checked ? 'checked' : ''}>
        <span class="track"></span>
        <span>${label}</span>
      </label>
      ${hint ? html`<span class="hint">${hint}</span>` : ''}
    </div>`;
}

export function checkboxField({ label, name, checked = false }) {
  return html`
    <label class="row gap-2">
      <input class="checkbox" type="checkbox" name="${name}" ${checked ? 'checked' : ''}>
      <span class="text-sm">${label}</span>
    </label>`;
}

/** Reads a form into a plain object; `data-bool` checkboxes use `checked`. */
export function readForm(form) {
  const data = {};
  new FormData(form).forEach((value, key) => {
    data[key] = value;
  });
  form.querySelectorAll('input[type="checkbox"][data-bool]').forEach((el) => {
    data[el.name] = el.checked;
  });
  return data;
}

/** Disables a button and shows a busy label; restores the original label. */
export function setBusy(button, busy, busyLabel = 'Working…') {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = busyLabel;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}

/** Shows a form-level error box, replacing any previous one. */
export function fieldError(form, message) {
  clearFieldError(form);
  if (!message) return;
  const box = document.createElement('div');
  box.className = 'form-error';
  box.textContent = message;
  form.prepend(box);
}

export function clearFieldError(form) {
  const box = form.querySelector('.form-error');
  if (box) box.remove();
}

export function clearFieldErrors(form) {
  form.querySelectorAll('.form-error').forEach((box) => box.remove());
  form.querySelectorAll('.input.error, .select.error').forEach((input) => input.classList.remove('error'));
}

/** Renders per-field errors returned by parseFieldErrors into a form. */
export function showFieldErrors(form, fields) {
  clearFieldErrors(form);
  const entries = Object.entries(fields || {});
  const formMessage = fields && fields.__form__;
  if (formMessage) fieldError(form, formMessage);
  for (const [key, message] of entries) {
    if (key === '__form__') continue;
    const input = form.querySelector(`[name="${key}"]`);
    if (!input) continue;
    input.classList.add('error');
    const box = document.createElement('div');
    box.className = 'form-error';
    box.textContent = message;
    (input.closest('.field') || input.parentNode).appendChild(box);
  }
}