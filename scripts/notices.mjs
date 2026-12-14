// The third-party notices shipped with the bundles (dist/THIRD_PARTY_NOTICES.md): every npm package with code in a
// bundle, with its version, licence and the licence text it ships. An MIT or BSD notice must travel with the code it
// covers, and the bundles are minified with their comments dropped.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The packages whose files are inputs of these esbuild metafiles, sorted by name. */
export function bundledPackages(metafiles) {
  const roots = new Set();
  for (const mf of metafiles) {
    for (const input of Object.keys(mf.inputs)) {
      const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input.replaceAll('\\', '/'));
      if (m) roots.add(m[1]);
    }
  }
  const seen = new Map();
  for (const root of roots) {
    const pj = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const license = typeof pj.license === 'string' ? pj.license : pj.license?.type ?? (pj.licenses ?? []).map((l) => l.type ?? l).join(' OR ');
    const file = readdirSync(root).find((f) => /^(?:licen[cs]e|copying)(?:[.-].*)?$/i.test(f));
    const text = file ? readFileSync(join(root, file), 'utf8').trim() : '';
    if (!license && !text) throw new Error(`${pj.name} is bundled, but states no licence`);
    const repo = (typeof pj.repository === 'string' ? pj.repository : pj.repository?.url)?.replace(/^git\+/, '');
    seen.set(`${pj.name}@${pj.version}`, { name: pj.name, version: pj.version, license: license || 'see the licence text', repo, text });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function noticesText(pkgs) {
  let md = '# Third-party notices\n\nagentsurf is MIT licensed (LICENSE); NOTICE names the projects it adapted code from, and Lightpanda.\n';
  md += 'The bundled files in dist/ include these packages, each under its own licence:\n\n';
  for (const p of pkgs) md += `- ${p.name} ${p.version}: ${p.license}\n`;
  for (const p of pkgs) {
    md += `\n## ${p.name} ${p.version} (${p.license})\n\n`;
    if (p.repo) md += `${p.repo}\n\n`;
    md += p.text ? '```\n' + p.text + '\n```\n' : `The package ships no licence file; its package.json states ${p.license}.\n`;
  }
  return md;
}
