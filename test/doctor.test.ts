import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../src/engines/chrome/launch.ts';

function doctor(args: string[], extra: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'surf-doctor-'));
  try {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), 'doctor', ...args], {
      encoding: 'utf8', cwd: dir, timeout: 40_000,
      env: {
        ...process.env, DO_NOT_TRACK: '1', AGENTSURF_HOME: dir, AGENTSURF_USAGE_LOG: '',
        AGENTSURF_STORE: 'broken:', AGENTSURF_LIGHTPANDA: '0', AGENTSURF_GHOST: '1',
        AGENTSURF_NO_BROWSER: '0', AGENTSURF_CHROME_ENGINE: '1',
        AGENTSURF_PROXY: 'http://private.example:3128', AGENTSURF_CDP: 'http://private.example:3000',
        AGENTSURF_SECRETS_CMD: 'invalid-secret-command', ...extra,
      },
    });
    assert.ifError(result.error);
    assert.doesNotMatch(result.stdout + result.stderr, /private\.example|invalid-secret-command/);
    assert.deepEqual(readdirSync(dir), [], 'no state, screenshots or helper files');
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('doctor checks the built-in engines in memory and reports only requested tasks', () => {
  const r = doctor(['--check', 'wire,ghost', '--json', '--no-browser']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const report = JSON.parse(r.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.network, 'skipped');
  assert.equal(report.browser, null);
  assert.match(report.version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(report.engines.filter((e: any) => e.check?.ok).map((e: any) => e.engine), ['wire', 'ghost']);
  assert.doesNotMatch(r.stdout, /127\.0\.0\.1|Saturday/);
});

test('doctor distinguishes disabled and missing engines, reports other checks after a failure', () => {
  const r = doctor(['--check=ghost,chrome,wire', '--no-ghost', '--json'], { AGENTSURF_CHROME: '/missing/chromium' });
  assert.equal(r.status, 1, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.ok, false);
  const row = (name: string) => report.engines.find((e: any) => e.engine === name);
  assert.equal(row('ghost').status, 'disabled');
  assert.equal(row('chrome').status, 'missing');
  assert.match(row('chrome').hint, /AGENTSURF_CHROME/);
  assert.equal(row('chrome').check.ok, false);
  assert.equal(row('wire').check.ok, true);
});

test('offline inventory does not launch a browser or contact a remote endpoint', () => {
  const r = doctor(['--offline', '--no-browser']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Full browsers disabled/);
  assert.match(r.stdout, /network skipped/);
  assert.doesNotMatch(r.stdout, /passed/);
});

test('doctor rejects misspelled and incomplete checks', () => {
  for (const flags of [['--check=wire,typo'], ['--check'], ['--chek=wire'], ['--check', 'ghost', '--check=wire', '--no-ghost']]) {
    const r = doctor(flags);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /--check wire,ghost,chrome/);
  }
});

test('a local Chrome check clicks, verifies text and captures pixels', { skip: !findBrowser() }, () => {
  const r = doctor(['--check', 'chrome']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /chrome .*passed .*screenshot/);
});
