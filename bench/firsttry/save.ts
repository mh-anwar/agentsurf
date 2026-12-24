// Saves the page model of each address in pages.json, so that the same targets can be resolved against the same pages
// before and after a change: node bench/firsttry/save.ts DIR [name…]

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAgentsurf } from '../../src/index.ts';
import { MemoryStore } from '../../src/store/index.ts';
import { loadSession } from '../../src/session.ts';

const [dir, ...only] = process.argv.slice(2);
if (!dir) throw new Error('usage: node bench/firsttry/save.ts DIR [name…]');
mkdirSync(dir, { recursive: true });
const pages = JSON.parse(readFileSync(new URL('pages.json', import.meta.url), 'utf8')) as Record<string, string>;
const store = new MemoryStore();
const rt = await createAgentsurf({ store, atlas: false });
await Promise.all(
  Object.entries(pages).filter(([n]) => !only.length || only.includes(n)).map(async ([name, url]) => {
    const r = await rt.run(name, `open('${url}')`, { interactive: true });
    const rec = await loadSession(store, name);
    if (!r.ok || !rec.page) return console.log(name, 'not saved:', r.text.slice(0, 160));
    writeFileSync(join(dir, name + '.json'), JSON.stringify(rec.page));
    console.log(name, rec.page.tier, rec.page.status, rec.page.blocks.length, 'blocks');
  }),
);
await rt.close();
