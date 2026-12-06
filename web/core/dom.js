// DOM helpers: escaping, a tagged-template `html` builder, and small
// traversal utilities. Interpolated values are escaped by default; pass
// `raw(...)` for trusted static markup (icons) and any DOM node to embed.

// Built by concatenation so the file never contains literal entities.
const ESCAPE_MAP = {
  '&': '&' + 'amp;',
  '<': '&' + 'lt;',
  '>': '&' + 'gt;',
  '"': '&' + 'quot;',
  "'": '&' + '#39;',
};

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch]);
}

// Wraps trusted static markup so `html` inserts it verbatim.
export function raw(value) {
  return { __trusted: String(value) };
}

export function isRaw(value) {
  return value !== null && typeof value === 'object' && typeof value.__trusted === 'string';
}

const TEMPLATE_CACHE = new Map();
const MARKER_PREFIX = 'mtc:';

function cloneTemplate(markup) {
  let cached = TEMPLATE_CACHE.get(markup);
  if (!cached) {
    const template = document.createElement('template');
    template.innerHTML = markup;
    cached = template.content;
    TEMPLATE_CACHE.set(markup, cached);
  }
  return cached.cloneNode(true);
}

function spliceNodes(fragment, nodes) {
  if (!nodes.length) return fragment;
  const markers = [];
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_COMMENT);
  while (walker.nextNode()) {
    const data = walker.currentNode.data;
    if (data.startsWith(MARKER_PREFIX)) markers.push([walker.currentNode, Number(data.slice(4))]);
  }
  for (const [comment, index] of markers) {
    const value = nodes[index];
    const parent = comment.parentNode;
    if (value instanceof Node) parent.replaceChild(value, comment);
    else parent.replaceChild(document.createTextNode(value == null ? '' : String(value)), comment);
  }
  return fragment;
}

/**
 * Tagged template that returns a DocumentFragment.
 * Values are escaped; arrays are flattened; DOM nodes and raw() markup are
 * inserted as-is. `null`/`undefined` render as nothing.
 */
export function html(strings, ...values) {
  let markup = '';
  const nodes = [];
  const append = (value) => {
    if (value instanceof Node) {
      markup += `<!--${MARKER_PREFIX}${nodes.length}-->`;
      nodes.push(value);
    } else if (isRaw(value)) {
      markup += value.__trusted;
    } else if (Array.isArray(value)) {
      value.forEach(append);
    } else {
      markup += escapeHtml(value);
    }
  };

  strings.forEach((part, index) => {
    markup += part;
    if (index < values.length) append(values[index]);
  });

  return spliceNodes(cloneTemplate(markup), nodes);
}

/** Replaces the contents of `container` with template output. */
export function render(container, content) {
  const children = content instanceof DocumentFragment ? [...content.childNodes] : [content];
  container.replaceChildren(...children);
  return container;
}

export function qs(selector, scope = document) {
  return scope.querySelector(selector);
}

export function qsa(selector, scope = document) {
  return [...scope.querySelectorAll(selector)];
}

/** Clears an element. */
export function clear(node) {
  node.replaceChildren();
  return node;
}

/** Focusable elements inside a container (for focus traps). */
export function focusable(container) {
  return [...container.querySelectorAll(
    'a[href], button:not([disabled]), textarea, input:not([type="hidden"]), select, [tabindex]:not([tabindex="-1"])'
  )].filter((el) => el.offsetParent !== null);
}

/** Debounce that also flushes on demand. */
export function debounce(fn, wait = 200) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}