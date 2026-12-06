// Shared peer configuration drawer: config, template, or QR for one peer.
// `scope` selects the API surface: 'admin' (/api/clients/:id/...) or
// 'client' (/api/client/clients/:id/...).

import { openDrawer } from './drawer.js';
import { notify } from './toast.js';
import { copyText, downloadText } from '../core/format.js';
import { errorMessage } from '../core/api.js';

function basePath(id, scope) {
  return scope === 'client' ? `/api/client/clients/${id}` : `/api/clients/${id}`;
}

export function openConfigDrawer(id, kind = 'config', scope = 'admin') {
  const isQr = kind === 'qr';
  const base = basePath(id, scope);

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
        img.src = `${base}/qr?v=${Date.now()}`;
        img.addEventListener('error', () => {
          body.innerHTML = '';
          const note = document.createElement('div');
          note.className = 'login-error';
          note.textContent = 'QR unavailable for device-held keys.';
          body.appendChild(note);
        });
        body.replaceChildren(img);
        return;
      }

      let text = '';
      let filename = 'wg.conf';
      fetch(`${base}/${kind}`, { credentials: 'same-origin' })
        .then(async (response) => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
          return data;
        })
        .then((data) => {
          text = data.config || '';
          filename = data.filename || filename;
          body.replaceChildren();
          const pre = document.createElement('pre');
          pre.className = 'code';
          pre.textContent = text;
          body.appendChild(pre);
        })
        .catch((err) => {
          body.innerHTML = '';
          const box = document.createElement('div');
          box.className = 'login-error';
          box.textContent = errorMessage(err);
          body.appendChild(box);
        });

      drawer.querySelector('#cd-copy').addEventListener('click', async () => {
        notify[(await copyText(text)) ? 'success' : 'error'](text ? 'Copied to clipboard' : 'Nothing to copy');
      });
      drawer.querySelector('#cd-download').addEventListener('click', () => {
        if (!text) {
          notify.error('Nothing to download');
          return;
        }
        downloadText(filename, text);
      });
    },
  });
}