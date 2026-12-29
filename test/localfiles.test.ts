// open('file:///…'): pages from disk, served on loopback under a path nobody can guess, from the allowed folders only.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAgentsurf, type Runtime } from '../src/index.ts';
import { localPage } from '../src/localfiles.ts';

const dir = join(import.meta.dirname, 'fixtures/localfiles');
const url = (f: string) => String(pathToFileURL(join(dir, f)));

describe('pages from disk', () => {
  let rt: Runtime;
  before(async () => {
    rt = await createAgentsurf({ store: 'memory:', ghost: false, env: { AGENTSURF_ALLOW_PRIVATE: '1', AGENTSURF_USAGE_LOG: '', AGENTSURF_ATLAS: '0' } });
  });
  after(() => rt?.close());

  it('opens one, and its relative links work', async () => {
    const r = await rt.run('f', `open('${url('site/mock up.html')}'); click('Two')`);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /Second/);
  });

  it('refuses other folders, hidden files and links that lead out', async () => {
    const roots = [join(dir, 'site')];
    for (const f of ['outside.html', 'site/.hidden/k.html', 'site/link.html']) await assert.rejects(localPage(url(f), roots), /outside the folders/);
    await assert.rejects(localPage(url('outside.html'), roots), { hint: /AGENTSURF_FILES=\/absolute\/path\/to\/folder/ });
    const at = await localPage(url('site/two.html'), roots);
    assert.equal((await fetch(at)).status, 200);
    assert.equal((await fetch(new URL('/two.html', at))).status, 403);
    assert.equal((await fetch(at.replace('two.html', '.hidden/k.html'))).status, 404);
    assert.equal((await fetch(at.replace('two.html', 'link.html'))).status, 404);
    assert.equal((await fetch(at, { method: 'POST' })).status, 403);
  });

  it('a number that is no link is not an address', async () => {
    const r = await rt.run('n', "open('280')");
    assert.match(r.text, /there is no link 280/);
  });
});
