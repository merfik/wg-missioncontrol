// Sortable, responsive data table builder plus empty/skeleton states.
// Cell renderers return strings OR DOM nodes (html`` fragments).

import { html, escapeHtml } from '../core/dom.js';

const SORT_ASC = '▲';
const SORT_DESC = '▼';

export function buildTable({ columns, rows, sortKey = null, sortDir = 1, onSort = null }) {
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';

  const table = document.createElement('table');
  table.className = 'data';

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  columns.forEach((col) => {
    const th = document.createElement('th');
    th.textContent = col.label || '';
    if (col.className) th.className = col.className;
    if (col.sortable) {
      th.classList.add('sortable');
      const sorted = sortKey === col.key;
      th.classList.toggle('sorted', sorted);
      const indicator = document.createElement('span');
      indicator.className = 'sort-ind';
      indicator.textContent = sorted ? (sortDir === 1 ? SORT_ASC : SORT_DESC) : '↕';
      th.appendChild(indicator);
      th.addEventListener('click', () => onSort && onSort(col.key));
    }
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  rows.forEach((row) => {
    const tr = document.createElement('tr');
    columns.forEach((col) => {
      const td = document.createElement('td');
      if (col.className) td.className = col.className;
      if (col.dataLabel !== false) td.setAttribute('data-label', col.label || '');
      else td.classList.add('no-label');
      const content = col.render ? col.render(row) : row[col.key];
      if (content instanceof Node) td.appendChild(content);
      else td.innerHTML = content === undefined || content === null ? '' : String(content);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);

  wrap.appendChild(table);
  return wrap;
}

export function emptyState({ title = 'Nothing here', hint = '', icon = '' }) {
  return html`
    <div class="empty">
      ${icon ? html`<div class="empty-icon">${icon}</div>` : ''}
      <div class="empty-title">${escapeHtml(title)}</div>
      ${hint ? html`<div class="muted">${escapeHtml(hint)}</div>` : ''}
    </div>`;
}

export function skeletonCard() {
  const card = document.createElement('div');
  card.className = 'skeleton card';
  return card;
}