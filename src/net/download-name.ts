/** The file name a download is saved under: Content-Disposition's (filename* first), else the URL's last segment. */
export function downloadName(disposition: string, url: string): string {
  let name = '';
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(disposition);
  if (star) {
    try {
      name = decodeURIComponent(star[2].trim().replace(/^"|"$/g, ''));
    } catch {}
  }
  if (!name) {
    const m = /filename\s*=\s*("((?:[^"\\]|\\.)*)"|[^;]+)/i.exec(disposition);
    if (m) name = (m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[1]).trim();
  }
  if (!name) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch {}
  }
  // never a path: only the last segment, no control characters, no leading dots
  return (name.replace(/\\/g, '/').split('/').pop() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim() || 'download';
}
