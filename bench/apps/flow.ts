import { steps } from '../../src/native.ts';
import type { SurfSession, SurfSteps } from '../../src/native.mjs';
import { todos } from './set.ts';
import type { Page } from './server.ts';

type Action = { name: string, act: (text: string) => SurfSteps, check: (text: string) => boolean };
function control(text: string, regex: RegExp) {
  const match = text.match(regex);
  if (!match) throw Error('missing control ' + (regex.source.startsWith('Amber') ? 'delete button after hover' : regex));
  return Number(match[1]);
}
const input = /\{(?:new todo[^}]*|what needs to be done\?|enter a new todo\.)\}(\d+)/i;
const names = ['Cobalt', 'Amber', 'Silver'];
const toggle = /\{\[ \][^}]*\}(\d+) Cobalt/;
function todo(url: string): Action[] {
  const rows = (want: number[], left: number) => (text: string) =>
    names.every((word, i) => text.split(word).length - 1 === Number(want.includes(i))) &&
    new RegExp('\\b' + left + ' items? left', 'i').test(text);
  return [
    { name: 'open', act: () => steps().open(url), check: t => input.test(t) && !names.some(n => t.includes(n)) },
    ...names.map((word, i) => ({ name: 'add ' + word,
      act: (t: string) => steps().fill(control(t, input), word).press('Enter'),
      check: rows([0, 1, 2].slice(0, i + 1), i + 1) })),
    { name: 'complete', act: t => steps().click(control(t, toggle)), check: rows([0,1,2], 2) },
    { name: 'active', act: () => steps().click('Active'), check: rows([1,2], 2) },
    { name: 'completed', act: () => steps().click('Completed'), check: rows([0], 2) },
    { name: 'all', act: () => steps().click('All'), check: rows([0,1,2], 2) },
    { name: 'clear', act: () => steps().click('Clear completed'), check: rows([1,2], 2) },
    { name: 'hover', act: t => steps().hover(control(t, /\{\[ \][^}]*\}(\d+) Amber/)), check: rows([1,2], 2) },
    { name: 'delete', act: t => steps().click(control(t, /Amber\s*\[(?:destroy[^\]]*|delete[^\]]*|remove[^\]]*|button|×)\](\d+)/i)), check: rows([2], 1) },
  ];
}
function flow({ name, group, url }: Page): Action[] {
  const open = () => steps().open(url);
  if (group !== 'apps') return [{ name: 'open', act: open, check: t => t.trim().length > 0 }];
  if (todos.includes(name)) return todo(url);
  if (name === 'htmx') return [
    { name: 'open', act: open, check: t => t.includes('[Click Me]') },
    { name: 'swap', act: () => steps().click('Click Me'), check: t => t.includes('Received click') && !t.includes('[Click Me]') },
  ];
  if (name === 'stimulus') return [
    { name: 'open', act: open, check: t => t.includes('[Greet]') && !t.includes('Hello,') },
    ...['Cobalt', 'Amber'].map(word => ({ name: 'greet ' + word,
      act: (t: string) => steps().fill(control(t, /\{input[^}]*\}(\d+)/), word).click('Greet'),
      check: (t: string) => t.includes('Hello, ' + word + '!') && t.split('Hello,').length === 2 })),
  ];
  return [0,1,2,3].map(i => ({
    name: i ? 'increment ' + i : 'open',
    act: t => i ? steps().click(control(t, /\[inc[^\]]*\](\d+)/i)) : open(),
    check: t => t.replace(/\](\d+)/g, ']').replace(/[\[\]]/g, '').trim() ===
      (name === 'solid' ? 'Increment ' + (2+i) : name === 'petite' ? i + ' inc' : 'Increment ' + i),
  }));
}

export async function run(session: SurfSession, page: Page, engine: string) {
  const checks: { name: string, ok: boolean, error?: string, skipped?: boolean }[] = [];
  let text = '', error = '';
  for (const { name, act, check } of flow(page)) {
    if (error) { checks.push({ name, ok: false, skipped: true }); continue; }
    try {
      const a = act(text);
      const program = name === 'open' ? a : a.view();
      const options = { signal: AbortSignal.timeout(5000) };
      let r = await session.run(program, options);
      // This is the synthetic Amber item on the isolated TodoMVC origin only.
      const token = r.text.match(/needs the user's approval.*confirm\('([a-f0-9]+)'\)/)?.[1];
      if (name === 'delete' && !r.ok && token) r = await session.run(`confirm('${token}'); ${program}`, options);
      text = r.text.split(' [' + engine + ']\n').slice(1).join('\n').replace(/^\([^\n]*\)\n/, '');
      if (!r.ok) error = r.text.slice(0, 240);
      else if (r.stats.tier !== engine) error = 'unexpected tier ' + r.stats.tier;
      else if (!check(text)) error = 'unexpected text: ' + text.slice(0, 300);
      if (page.group !== 'apps') text = r.text;
    } catch (e) { error = String(e); }
    checks.push({ name, ok: !error, error: error || undefined });
    if (process.env.TRACE_APPS) console.error(page.name, name, text, error);
  }
  return { checks, ok: !error, text: page.group === 'apps' ? '' : text };
}
