// Form helpers.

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

export function fieldError(form, message) {
  clearFieldError(form);
  if (!message) return;
  let box = form.querySelector('.form-error');
  if (!box) {
    box = document.createElement('div');
    box.className = 'login-error show form-error';
    form.prepend(box);
  }
  box.textContent = message;
}

export function clearFieldError(form) {
  const box = form.querySelector('.form-error');
  if (box) box.remove();
}