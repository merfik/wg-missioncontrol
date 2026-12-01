// Sortable, responsive data table builder.
import { escapeHtml } from '../util.js';

export function buildTable({ columns, rows, sort = null, onSort = null }) {
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  const table = document.createElement('table');
  table.className = 'data';

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  columns.forEach((col) => {
    const th = document.createElement('th');
    th.textContent = col.label;
    if (col.className) th.className = col.className;
    if (col.sortable) {
      th.style.cursor = 'pointer';
      th.addEventListener('click', () => {
        if (onSort) onSort(col.key);
      });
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
      if (col.dataLabel !== false) td.setAttribute('data-label', col.label);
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
  const div = document.createElement('div');
  div.className = 'empty';
  div.innerHTML =
    (icon || '') +
    '<div class="empty-title">' + escapeHtml(title) + '</div>' +
    (hint ? '<div class="muted">' + escapeHtml(hint) + '</div>' : '');
  return div;
}

export function skeletonRows(cols, count = 4) {
  const wrap = document.createElement('div');
  wrap.className = 'card';
  for (let i = 0; i < count; i += 1) {
    const line = document.createElement('div');
    line.className = 'skeleton line';
    line.style.width = (60 + Math.random() * 30) + '%';
    wrap.appendChild(line);
  }
  return wrap;
}