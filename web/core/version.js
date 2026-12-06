// Asset version stamp. The HTML shells pin `?v=` on their CSS/JS tags and the
// module graph revalidates on every deploy (nginx sends `expires -1`); keep the
// value in sync with the `?v=` query strings in the *.html entry points.

export const ASSET_VERSION = '1.2.0-20261201c';

export function versioned(href) {
  const separator = href.includes('?') ? '&' : '?';
  return href + separator + 'v=' + ASSET_VERSION;
}