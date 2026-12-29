import { homedir } from 'node:os';
import { join } from 'node:path';

export const cache = join(homedir(), '.cache/agentsurf-bench/apps');
export const todos = [
  'react', 'react-redux', 'vue', 'svelte', 'angular', 'preact', 'emberjs', 'lit', 'backbone',
  'javascript-es5', 'javascript-es6', 'web-components', 'jquery', 'elm', 'mithril', 'knockoutjs', 'ractive',
];
export function directory(name: string) {
  const suffix = ['elm', 'mithril', 'knockoutjs', 'ractive'].includes(name) ? '' :
    name === 'angular' ? 'dist/browser' : name === 'emberjs' ? 'todomvc/dist' : 'dist';
  return join(cache, 'examples', name, suffix);
}

export const live = {
  hn: 'news.ycombinator.com/', lobsters: 'lobste.rs/', linux: 'www.kernel.org/',
  python: 'docs.python.org/3/library/asyncio.html', go: 'go.dev/doc/', rust: 'doc.rust-lang.org/book/',
  sqlite: 'www.sqlite.org/lang.html', postgres: 'www.postgresql.org/docs/current/',
  mdn: 'developer.mozilla.org/en-US/docs/Web/API/Document/querySelector',
  react: 'react.dev/learn', next: 'nextjs.org/docs', nuxt: 'nuxt.com/docs/4.x/getting-started/introduction',
  svelte: 'svelte.dev/docs/svelte/overview', astro: 'docs.astro.build/en/getting-started/',
  vite: 'vite.dev/guide/', vue: 'vuejs.org/guide/introduction.html', django: 'docs.djangoproject.com/en/5.2/',
  shop: 'books.toscrape.com/', quotes: 'quotes.toscrape.com/', blog: 'simonwillison.net/',
  css: 'meyerweb.com/eric/thoughts/', julia: 'jvns.ca/', web: 'www.w3.org/TR/webdriver2/',
  rfc: 'www.rfc-editor.org/rfc/rfc9110.html', html: 'html.spec.whatwg.org/multipage/',
  npm: 'docs.npmjs.com/', git: 'git-scm.com/docs/git-status', curl: 'curl.se/docs/',
  zig: 'ziglang.org/', science: 'arxiv.org/abs/2310.06825',
};

export const extras = ['alpine', 'petite', 'stimulus', 'solid', 'htmx'];
export const farmPaths = [
  '/shop', '/shop/products', '/shop/search?q=lamp', '/shop/cart', '/spa', '/spa-vue', '/spa-preact', '/spa-vanilla',
  '/news', '/news/newest', '/docs', '/docs/cli-reference', '/docs/api-overview', '/forms/controls', '/forms/wizard/1',
  '/bank/login', '/hard/shadow', '/hard/frames', '/hard/tabs', '/hard/infinite', '/hard/chart', '/misc',
];
