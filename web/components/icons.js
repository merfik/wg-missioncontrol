// Static SVG icon set (24x24, stroke-based, currentColor).
// Plain strings so they can be embedded with `raw(...)` in templates.

const stroke = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

export const icons = {
  overview: `<svg viewBox="0 0 24 24" width="18" height="18" ${stroke}><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M3 9h18"></path><path d="M9 21V9"></path></svg>`,
  traffic: `<svg viewBox="0 0 24 24" width="18" height="18" ${stroke}><polyline points="13 2 3 14 21 14"></polyline><path d="M1 12h22"></path></svg>`,
  peers: `<svg viewBox="0 0 24 24" width="18" height="18" ${stroke}><path d="M12 2l9 5v10l-9 5-9-5V7z"></path><path d="M12 22V12"></path></svg>`,
  interfaces: `<svg viewBox="0 0 24 24" width="18" height="18" ${stroke}><rect x="2" y="4" width="20" height="12" rx="2"></rect><path d="M8 20h8"></path><path d="M12 16v4"></path></svg>`,
  access: `<svg viewBox="0 0 24 24" width="18" height="18" ${stroke}><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>`,
  activity: `<svg viewBox="0 0 24 24" width="18" height="18" ${stroke}><path d="M3 12a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"></path><path d="M10 12a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1z"></path><path d="M17 12a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1z"></path></svg>`,
  settings: `<svg viewBox="0 0 24 24" width="18" height="18" ${stroke}><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`,
  setup: `<svg viewBox="0 0 24 24" width="18" height="18" ${stroke}><path d="M12 2v4"></path><path d="M12 18v4"></path><path d="M4.93 4.93l2.83 2.83"></path><path d="M16.24 16.24l2.83 2.83"></path><path d="M2 12h4"></path><path d="M18 12h4"></path></svg>`,

  search: `<svg viewBox="0 0 24 24" width="16" height="16" ${stroke}><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>`,
  plus: `<svg viewBox="0 0 24 24" width="16" height="16" ${stroke}><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`,
  refresh: `<svg viewBox="0 0 24 24" width="16" height="16" ${stroke}><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>`,
  empty: `<svg viewBox="0 0 24 24" width="40" height="40" ${stroke}><circle cx="12" cy="12" r="9"></circle><path d="M9 9h.01"></path><path d="M15 9h.01"></path><path d="M8.5 15a5 5 0 0 0 7 0"></path></svg>`,
  warning: `<svg viewBox="0 0 24 24" width="16" height="16" ${stroke}><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`,
};