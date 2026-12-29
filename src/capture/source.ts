import { realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, parse, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listVerdict, loadPolicy } from '../guard/policy.ts';
import { inside, localPage, relativePage, singlePage } from '../localfiles.ts';
import { captureUrl } from './page.ts';

// Capture runs a trusted local program. There is no session, vault or saved browser state.
export function prepareSource(source: string): { getUrl: () => Promise<string>; warning?: string } {
  const policy = loadPolicy({ ...process.env, AGENTSURF_SECRETS_CMD: undefined, AGENTSURF_SECRETS_FILE: undefined });
  if (policy.mode !== 'local' || !policy.allowPrivate || policy.readOnly) {
    throw new Error('Capture needs local mode with private addresses and interactions allowed');
  }
  if (/^[/\\]{2}/.test(source)) throw new Error('Choose a local HTML file or an explicit loopback HTTP(S) URL');
  const url = /^https?:\/\//i.test(source) ? captureUrl(source) : undefined;
  const denied = listVerdict(policy, url?.hostname ?? '127.0.0.1');
  if (denied) throw new Error(denied);
  if (url) return { getUrl: async () => url.href };
  const local = /^file:/i.test(source) ? URL.parse(relativePage(source) ?? source) : undefined;
  if (local === null || local?.hostname) throw new Error('Use a local file URL without a remote host');
  const file = local ? fileURLToPath(local) : resolve(source);
  const suffix = local ? local.search + local.hash : '';
  let real: string;
  try {
    real = realpathSync(file);
    if (!statSync(real).isFile() || !/\.html?$/i.test(real)) throw new Error();
  } catch {
    throw new Error('Capture needs an existing .html or .htm file or a loopback HTTP(S) URL');
  }
  const roots = [process.cwd(), ...(process.env.AGENTSURF_FILES ?? '').split(delimiter).filter(Boolean)].map(root => resolve(root));
  const approved = (path: string) => roots.some(root => root !== parse(root).root && inside(root, path));
  // Only share the HTML's own directory for sibling assets, and only under an approved root.
  if (approved(file) && approved(real)) return { getUrl: () => localPage(pathToFileURL(real).href + suffix, [dirname(real)]) };
  if (!inside(parse(file).root, file) || !inside(parse(real).root, real)) throw new Error('Capture cannot open hidden files or folders');
  return {
    getUrl: async () => (await singlePage(real)) + suffix,
    warning: 'Only the HTML file is available. To load sibling assets, run from its directory or include it in AGENTSURF_FILES.',
  };
}
