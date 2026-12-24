// Public sites whose pages a plain HTTP read does not get (script-built, or refused without a browser), seen in
// bench/firstopen. A prior only: the browser is started while plain HTTP is still asked, and what the atlas learns
// about a site replaces it. Add a site only after measuring it.

const SITES = [
  'bsky.app',
  'crates.io',
  'excalidraw.com',
  'hn.algolia.com',
  'npmjs.com',
  'openstreetmap.org',
  'reddit.com',
  'regex101.com',
  'stackoverflow.com',
  'youtube.com',
];

export function needsBrowser(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return SITES.some((s) => host === s || host.endsWith('.' + s));
}
