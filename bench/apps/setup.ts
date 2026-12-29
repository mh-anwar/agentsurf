import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cache } from './set.ts';

mkdirSync(cache, { recursive: true });
async function download(file: string, url: string, sha: string) {
  const path = join(cache, file);
  const data = existsSync(path) ? readFileSync(path) : Buffer.from(await (await fetch(url)).arrayBuffer());
  if (createHash('sha256').update(data).digest('hex') !== sha) throw Error('SHA256 mismatch: ' + file);
  writeFileSync(path, data);
  return path;
}
const archive = await download('todo.tgz',
  'https://codeload.github.com/tastejs/todomvc/tar.gz/ff43b02e59dfa604386bb382034b2cd07c2bcd8a',
  '22fd7c5251b636773561cc0ab606896f48c8dbcad80e79b427989bfc0e134718');
execFileSync('tar', ['xzf', archive, '--strip-components=1', '--wildcards', '*/examples/*'], { cwd: cache });

// Extract the published examples from the docs. Only the page engines execute them.
const packs = [
  ['alpine', 'alpinejs', '3.14.9', '97dad7c0c81e659cfc8e7700055da9770f8186187cb9a8a76efb57e00d5ce52a', 'dist/cdn.min.js'],
  ['petite', 'petite-vue', '0.4.1', '03725441c7b14ed9fa4966eabf4d0c3eb9fed8550291ca9883c256e011caa1a2', 'dist/petite-vue.iife.js'],
  ['stimulus', '@hotwired/stimulus', '3.2.2', '4e42ca7b9348c2ff172f351f035792f0f91a8d29195632a45d5d8ed45d45413b', 'dist/stimulus.umd.js'],
  ['htmx', 'htmx.org', '2.0.4', 'a34988d1b9f005a458d593aa8d7486537cb878b8ac3b82703db1268983123ecc', 'dist/htmx.min.js'],
  ['solid', 'solid-js', '1.9.5', '5ac87fb183a94ebf45f41ccbdd14f8a6b03a72d0b3dc060631b3c8d8a4da429a', 'dist/solid.js'],
];
for (const [name, pkg, version, sha, js] of packs) {
  const file = pkg.split('/').pop() + '-' + version + '.tgz';
  const path = await download(file, 'https://registry.npmjs.org/' + pkg + '/-/' + file, sha);
  const extract = (p: string) => execFileSync('tar', ['xOf', path, 'package/' + p], { encoding: 'utf8' });
  const dir = join(cache, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'lib.js'), extract(js));
  const docs = name === 'alpine' ? readFileSync(await download('alpine.md',
    'https://raw.githubusercontent.com/alpinejs/alpine/v3.14.9/packages/docs/src/en/start-here.md',
    'e2979d2a16563edadbfdd861db8deb22460f14760df15b45feb20c8e0abeaf23'), 'utf8') : extract('README.md');
  const blocks = [...docs.matchAll(/`{3}(?:js|html)\n([\s\S]*?)\n`{3}/g)].map(m => m[1]);
  let html = blocks[0]?.replace(/https:\/\/unpkg.com\/[^"]+/, './lib.js');
  if (name === 'alpine') html = '<script defer src="./lib.js"></script>' + docs.match(/<div x-data="\{ count: 0 \}">[\s\S]*?<\/div>/)![0];
  if (name === 'stimulus') {
    const controller = blocks[1].slice(blocks[1].indexOf('class extends')).replace('extends Controller', 'extends Stimulus.Controller');
    html += '<script src="./lib.js"></script><script>Stimulus.Application.start().register("hello",' + controller + ')</script>';
  }
  if (name === 'solid') {
    // The README's precompiled example predates the lazy template factory.
    const local = (s: string) => s.replaceAll('"solid-js/web"', '"./web.js"').replaceAll('"solid-js"', '"./lib.js"');
    writeFileSync(join(dir, 'web.js'), local(extract('web/dist/web.js')));
    const counter = blocks.find(b => b.includes('const _tmpl$'))!.replace('_tmpl$.cloneNode(true)', '_tmpl$()');
    html = '<div id="app"></div><script type="module">' + local(counter) + '</script>';
  }
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>' + name + '</title>' + html);
}
