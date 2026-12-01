// Shared config / template / QR drawer for admin peer views.
import { api, errorMessage } from '../core/api.js';
import { escapeHtml, copyText, downloadText } from '../util.js';
import { openDrawer } from './drawer.js';
import { notify } from './toast.js';

export function openConfigDrawer(id, kind) {
  const isQr = kind === 'qr';
  openDrawer({
    title: isQr ? 'QR code' : (kind === 'config' ? 'Configuration' : 'Template'),
    body: '<div class="muted">Loading…</div>',
    footer: isQr
      ? '<button class="btn" data-close>Close</button>'
      : '<button class="btn" data-close>Close</button><button class="btn" id="cd-copy">Copy</button>' +
        '<button class="btn btn-primary" id="cd-download">Download</button>',
    onMount: (drawer) => {
      const body = drawer.querySelector('.drawer-body');
      if (isQr) {
        const img = document.createElement('img');
        img.alt = 'QR code';
        img.className = 'qr-box';
        img.src = '/api/clients/' + id + '/qr?v=' + Date.now();
        img.addEventListener('error', () => {
          body.innerHTML = '<div class="login-error show">QR unavailable for device-held keys.</div>';
        });
        body.innerHTML = '';
        body.appendChild(img);
        return;
      }
      let text = '';
      let filename = 'wg.conf';
      api.get('/api/clients/' + id + '/' + kind).then((res) => {
        text = res.config || '';
        filename = res.filename || filename;
        body.innerHTML = '<pre class="code"></pre>';
        body.querySelector('.code').textContent = text;
      }).catch((e) => {
        body.innerHTML = '<div class="login-error show">' + escapeHtml(errorMessage(e)) + '</div>';
      });
      drawer.querySelector('#cd-copy').addEventListener('click', async () => {
        notify[await copyText(text) ? 'success' : 'error']('Copied');
      });
      drawer.querySelector('#cd-download').addEventListener('click', () => downloadText(filename, text));
    },
  });
}