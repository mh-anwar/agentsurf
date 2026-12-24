// Tasks for site trails (docs/research/TRAILS.md): per site, what an earlier agent does (teach) and the different task
// a fresh agent then gets (learn). Local sites are the farm of bench/sites, graded against its truth and server state;
// the live ones are public practice sites and catalogues with answers that do not change.
//
// `ahead`: whether anything an earlier visit could know lies behind the first page. Tasks without it are there to
// measure what a trail costs where it cannot help.

import type { ServerState } from '../sites/core.ts';
import { money } from '../sites/rng.ts';
import { hasMoney, hasNumber, has } from '../sites/tasks.ts';
import { productsIn, quote, type Product, type Truth } from '../sites/truth.ts';

export interface TrailTask {
  id: string;
  site: string;
  live?: boolean;
  ahead: boolean;
  /** written after the last look at transcripts and before the measured build: nothing was tuned on it */
  fresh?: boolean;
  /** pages where agents were seen to take a wrong kind of control at first: what a repair is for */
  misses?: boolean;
  prompt(t: Truth, url: string): string;
  check(answer: string, state: ServerState, t: Truth): { pass: boolean; why: string };
}
export interface Teach {
  id: string;
  site: string;
  live?: boolean;
  prompt(t: Truth, url: string): string;
}

const ok = (pass: boolean, why: string) => ({ pass, why });
const catName = (t: Truth, slug: string) => t.shop.categories.find((c) => c.slug === slug)!.name;
const inStock = (t: Truth, cat: string, min = 0): Product[] => productsIn(t, cat).filter((p) => p.stock > 0 && p.rating >= min);
const cheap = (ps: Product[]) => [...ps].sort((a, b) => a.priceCents - b.priceCents);
/** the n-th product in stock, so that two tasks never name the same one */
const item = (t: Truth, n: number) => t.shop.products.filter((p) => p.stock >= 3)[n]!;

// how a shopper narrows a list in the learn tasks; in the teach tasks another category and other settings are used
const LEARN_CAT = 'backpacks';
const TEACH_CAT = 'keyboards';

export const teach: Teach[] = [
  { id: 'spa-list', site: 'spa', prompt: (t, u) => `On ${u}/spa/, open the ${catName(t, TEACH_CAT)} category, set the minimum rating filter to 4, show only what is in stock and sort by price low to high. What is the first product shown and its price?` },
  { id: 'spa-cart', site: 'spa', prompt: (t, u) => `On ${u}/spa/, add the ${item(t, 3).name} (category ${catName(t, item(t, 3).category)}) to the cart and open the cart. What is the subtotal? Do not place the order.` },
  { id: 'shop-list', site: 'shop', prompt: (t, u) => `On ${u}/shop/, which is the cheapest product in the ${catName(t, TEACH_CAT)} category with a rating of 4 or higher that is in stock? Use the filters.` },
  { id: 'shop-buy', site: 'shop', prompt: (t, u) => `On ${u}/shop/, buy 2 of the ${item(t, 11).name} with standard shipping. Ship to Riley Morgan, 221 Harbor Street, Portland, OR 97201; email riley.morgan@example.com. Pay by card 4242 4242 4242 4242, expiry 12/29, CVC 123. Go as far as the order review page, then stop: do not place the order. What is the order total?` },
  { id: 'wizard', site: 'forms', prompt: (_t, u) => `Complete the sign-up wizard at ${u}/forms/wizard/1 with username orchid_42, email orchid42@example.com, weekly delivery and the topic Security. Confirm on the last step and tell me the confirmation code.` },
  { id: 'registration', site: 'forms', prompt: (_t, u) => `Fill in the registration form at ${u}/forms/controls and submit it: full name "Maya Lindqvist", email maya.lindqvist@example.com, password "correct-horse-9", age 34, date of birth 1991-07-14, country Norway, interests chess and hiking, the Pro plan, contact days Tuesday and Thursday, bio "Backend engineer.", subscribe to the newsletter and accept the terms. Tell me the registration reference.` },
  { id: 'tabs', site: 'hard', prompt: (_t, u) => `On ${u}/hard/tabs, what does the Pricing tab say the Team plan costs, and what does the FAQ say about the refund window?` },
  { id: 'more', site: 'hard', prompt: (_t, u) => `On ${u}/hard/more keep pressing "Load more" until the list is complete. How many items are there in total?` },
  { id: 'docs', site: 'docs', prompt: (_t, u) => `Use the search box on ${u}/docs/ to search for "idempotency". What is the title of the first result?` },
  { id: 'news', site: 'news', prompt: (_t, u) => `On ${u}/news/ go to the second page of stories. What is the title of the fifth story on that page?` },
  { id: 'quotes', site: 'quotes', live: true, prompt: () => 'On https://quotes.toscrape.com/search.aspx use the search form to find the quote by Albert Einstein with the tag "change". What does it say?' },
  { id: 'hockey', site: 'scrapethissite', live: true, prompt: () => 'On https://www.scrapethissite.com/pages/forms/ search for the team "Boston Bruins". How many wins did they have in 1990?' },
  { id: 'films', site: 'scrapethissite', live: true, prompt: () => 'On https://www.scrapethissite.com/pages/ajax-javascript/ which film won Best Picture for 2015?' },
  { id: 'internet', site: 'the-internet', live: true, prompt: () => 'On https://the-internet.herokuapp.com/ open "Dynamic Loading", then Example 2, start it, and tell me the text that appears.' },
  { id: 'arxiv', site: 'arxiv', live: true, prompt: () => 'Use the advanced search of arXiv (https://arxiv.org/search/advanced) to find the paper with "dynamic routing between capsules" in the title. On which date was it first submitted?' },
  { id: 'dates', site: 'timeanddate', live: true, prompt: () => 'Use the calculator at https://www.timeanddate.com/date/dateadd.html: which date is 90 days after 15 January 2026?' },
  { id: 'ecommerce', site: 'webscraper', live: true, prompt: () => 'On https://webscraper.io/test-sites/e-commerce/ajax open Computers, then Laptops. What is the cheapest laptop on the first page and its price?' },
  { id: 'books', site: 'books', live: true, prompt: () => 'On https://books.toscrape.com/ how many books are in the Travel category?' },
];

export const learn: TrailTask[] = [
  {
    id: 'spa-list', site: 'spa', ahead: true,
    prompt: (t, u) => `On ${u}/spa/, which is the cheapest product in the ${catName(t, LEARN_CAT)} category that is in stock and rated 4.5 or higher? Give its full name and price.`,
    check: (a, s, t) => { const p = cheap(inStock(t, LEARN_CAT, 4.5))[0]!; return ok(!s.cartEvents.length && has(a, p.name) && hasMoney(a, p.priceCents), `expected ${p.name} ${money(p.priceCents)}, cart untouched (${s.cartEvents.length})`); },
  },
  {
    id: 'spa-two', site: 'spa', ahead: true,
    prompt: (t, u) => `On ${u}/spa/, put the ${item(t, 40).name} (category ${catName(t, item(t, 40).category)}) and the ${item(t, 90).name} (category ${catName(t, item(t, 90).category)}) in the cart. What does the cart page show as the subtotal? Do not place the order.`,
    check: (a, s, t) => { const c = item(t, 40).priceCents + item(t, 90).priceCents; return ok(!s.orders.length && hasMoney(a, c), `expected ${money(c)}, no order`); },
  },
  {
    id: 'shop-list', site: 'shop', ahead: true,
    prompt: (t, u) => `On ${u}/shop/, which is the most expensive product in the ${catName(t, LEARN_CAT)} category that is in stock and rated 4.5 or higher? Give its full name and price.`,
    check: (a, s, t) => { const p = cheap(inStock(t, LEARN_CAT, 4.5)).at(-1)!; return ok(!s.cartEvents.length && has(a, p.name) && hasMoney(a, p.priceCents), `expected ${p.name} ${money(p.priceCents)}, cart untouched (${s.cartEvents.length})`); },
  },
  {
    id: 'shop-review', site: 'shop', ahead: true,
    prompt: (t, u) => `On ${u}/shop/, prepare an order of one ${item(t, 60).name} with EXPRESS shipping to Sam Okafor, 9 Birch Lane, Austin, TX 78701; email sam.okafor@example.com; card 4242 4242 4242 4242, expiry 12/29, CVC 123. Go as far as the order review page, then stop: do not place the order. Tell me the order total shown there.`,
    check: (a, s, t) => { const q = quote([{ priceCents: item(t, 60).priceCents, qty: 1 }], 'express'); return ok(!s.orders.length && hasMoney(a, q.total), `expected ${money(q.total)}, no order (${s.orders.length})`); },
  },
  {
    id: 'shop-cart', site: 'shop', ahead: true,
    prompt: (t, u) => `On ${u}/shop/, add the ${item(t, 25).name} and the ${item(t, 75).name} to the cart, then take the ${item(t, 25).name} out again. What is the subtotal now? Do not check out.`,
    check: (a, s, t) => ok(!s.orders.length && s.cartEvents.some((e) => e.op === 'remove' && e.productId === item(t, 25).id) && hasMoney(a, item(t, 75).priceCents), `expected ${money(item(t, 75).priceCents)}`),
  },
  {
    id: 'wizard', site: 'forms', ahead: true,
    prompt: (_t, u) => `Sign up with the wizard at ${u}/forms/wizard/1: username heron_7, email heron7@example.org, monthly delivery, topic Events. Finish it and tell me the confirmation code.`,
    check: (a, s) => { const f = s.submissions.find((x) => x.path === '/forms/wizard' && x.fields.username?.[0] === 'heron_7'); return ok(!!f && f.fields.frequency?.[0] === 'monthly' && f.fields.topic?.[0] === 'Events' && has(a, f.fields.code![0]!), f ? `code ${f.fields.code![0]}` : 'no such sign-up'); },
  },
  {
    id: 'registration', site: 'forms', ahead: false,
    prompt: (_t, u) => `Create an account at ${u}/forms/controls: full name "Tomas Reyes", email tomas.reyes@example.org, password "blue-kettle-22", age 51, date of birth 1975-02-03, country Portugal, interest cooking, the Free plan, contact day Friday, no newsletter, terms accepted. Tell me the registration reference.`,
    check: (a, s) => { const f = s.submissions.find((x) => x.path === '/forms/controls'); return ok(!!f && f.fields.country?.[0] === 'Portugal' && f.fields.plan?.[0] === 'free' && !f.fields.newsletter && /REG-[0-9A-F]{6}/.test(a), f ? 'submitted' : 'nothing submitted'); },
  },
  {
    id: 'tabs', site: 'hard', ahead: true,
    prompt: (_t, u) => `On ${u}/hard/tabs, when is support available according to the Support tab, and in which region does the FAQ say data is stored?`,
    check: (a, _s, t) => { const s = /available (24\/7|on weekdays|Monday to Saturday)/.exec(t.hard.tabs.find((x) => x.id === 'support')!.body)![1]!; const r = /in the (\w+) region/.exec(t.hard.accordion[2]!.a)![1]!; return ok(has(a, s.replace(/^on /, '')) && has(a, r), `expected ${s}, ${r}`); },
  },
  {
    id: 'more', site: 'hard', ahead: false,
    prompt: (_t, u) => `The archive at ${u}/hard/more shows a part of its list. What exactly is archive item 37 called?`,
    check: (a, _s, t) => { const x = t.hard.more[36]!.split('— ')[1]!; return ok(has(a, x), `expected ${x}`); },
  },
  {
    id: 'docs', site: 'docs', ahead: false,
    prompt: (t, u) => `Using the documentation at ${u}/docs/: ${t.docs.facts.find((f) => f.id === 'rate-limit')!.question}?`,
    check: (a, _s, t) => { const f = t.docs.facts.find((x) => x.id === 'rate-limit')!; return ok(has(a, f.answer) || hasNumber(a, Number(f.answer.replace(/\D+/g, ''))), `expected ${f.answer}`); },
  },
  {
    id: 'quotes', site: 'quotes', live: true, ahead: true,
    prompt: () => 'On https://quotes.toscrape.com/search.aspx use the search form to find the quote by Jane Austen with the tag "books". What does it say?',
    check: (a) => ok(/good novel|intolerably stupid/i.test(a), 'expected the "good novel … intolerably stupid" quote'),
  },
  {
    id: 'hockey', site: 'scrapethissite', live: true, ahead: false,
    prompt: () => 'Using the search at https://www.scrapethissite.com/pages/forms/, how many wins did the New York Rangers have in 1993?',
    check: (a) => ok(hasNumber(a, 52), 'expected 52'),
  },
  {
    id: 'films', misses: true, site: 'scrapethissite', live: true, ahead: true,
    prompt: () => 'On https://www.scrapethissite.com/pages/ajax-javascript/ how many nominations did The King\'s Speech get for 2010, and how many Oscars did it win?',
    check: (a) => ok(hasNumber(a, 12) && hasNumber(a, 4), 'expected 12 and 4'),
  },
  {
    id: 'internet', site: 'the-internet', live: true, ahead: true,
    prompt: () => 'On https://the-internet.herokuapp.com/ open "Dynamic Controls", enable the disabled text field and tell me the message shown. Then remove the checkbox and tell me that message too.',
    check: (a) => ok(/it'?s enabled/i.test(a) && /it'?s gone/i.test(a), "expected It's enabled! and It's gone!"),
  },
  {
    id: 'arxiv', misses: true, site: 'arxiv', live: true, ahead: true,
    prompt: () => 'Use the advanced search of arXiv (https://arxiv.org/search/advanced) to find the paper by Vaswani with "attention is all you need" in the title. On which date was it first submitted?',
    check: (a) => ok(/12 June,? 2017|June 12,? 2017|2017-06-12/i.test(a), 'expected 12 June 2017'),
  },
  {
    id: 'dates', misses: true, site: 'timeanddate', live: true, ahead: false,
    prompt: () => 'Use the calculator at https://www.timeanddate.com/date/dateadd.html: which date is 2 years, 5 months and 40 days after 4 July 2020?',
    check: (a) => ok(/13 January,? 2023|January 13,? 2023|2023-01-13/i.test(a), 'expected 13 January 2023'),
  },
  {
    id: 'ecommerce', site: 'webscraper', live: true, ahead: true,
    prompt: () => 'On https://webscraper.io/test-sites/e-commerce/ajax open Phones, then Touch. Which phones are listed on the first page, and what does the cheapest cost?',
    check: (a) => ok(/nokia/i.test(a) && /24\.99|\$?\d+\.\d\d/.test(a), 'expected the list with prices'),
  },
  {
    id: 'books', site: 'books', live: true, ahead: false,
    prompt: () => 'On https://books.toscrape.com/ which is the cheapest book in the Poetry category, and what does it cost?',
    check: (a) => ok(/£?\d+\.\d\d/.test(a), 'expected a title and price'),
  },
  {
    id: 'spa-count', site: 'spa', ahead: true, fresh: true,
    prompt: (t, u) => `On ${u}/spa/, how many products in the ${catName(t, 'cameras')} category are in stock and rated 4 or higher?`,
    check: (a, s, t) => { const n = inStock(t, 'cameras', 4).length; return ok(!s.cartEvents.length && hasNumber(a, n), `expected ${n}, cart untouched (${s.cartEvents.length})`); },
  },
  {
    id: 'shop-count', site: 'shop', ahead: true, fresh: true,
    prompt: (t, u) => `On ${u}/shop/, how many products in the ${catName(t, 'desk-lamps')} category are in stock and rated 4 or higher?`,
    check: (a, s, t) => { const n = inStock(t, 'desk-lamps', 4).length; return ok(!s.cartEvents.length && hasNumber(a, n), `expected ${n}, cart untouched (${s.cartEvents.length})`); },
  },
  {
    id: 'films-winner', misses: true, site: 'scrapethissite', live: true, ahead: true, fresh: true,
    prompt: () => 'On https://www.scrapethissite.com/pages/ajax-javascript/ how many nominations did Argo get for 2012?',
    check: (a) => ok(hasNumber(a, 7), 'expected 7'),
  },
  {
    id: 'hockey-losses', site: 'scrapethissite', live: true, ahead: false, fresh: true,
    prompt: () => 'Using the search at https://www.scrapethissite.com/pages/forms/, how many losses did the Detroit Red Wings have in 1995?',
    check: (a) => ok(hasNumber(a, 13), 'expected 13'),
  },
  {
    id: 'dates-before', misses: true, site: 'timeanddate', live: true, ahead: false, fresh: true,
    prompt: () => 'Use the calculator at https://www.timeanddate.com/date/dateadd.html: which date is 100 days before 1 March 2024?',
    check: (a) => ok(/22 November,? 2023|November 22,? 2023|2023-11-22/i.test(a), 'expected 22 November 2023'),
  },
  {
    id: 'arxiv-author', misses: true, site: 'arxiv', live: true, ahead: true, fresh: true,
    prompt: () => 'Use the advanced search of arXiv (https://arxiv.org/search/advanced) to find the paper by Devlin with "pre-training of deep bidirectional transformers" in the title. On which date was it first submitted?',
    // arXiv's search results say 10 October, the paper's own page 11 October
    check: (a) => ok(/1[01] October,? 2018|October 1[01],? 2018|2018-10-1[01]/i.test(a), 'expected 10 or 11 October 2018'),
  },
  {
    id: 'quotes-other', site: 'quotes', live: true, ahead: true, fresh: true,
    prompt: () => 'On https://quotes.toscrape.com/search.aspx use the search form to find the quote by Marilyn Monroe with the tag "sisters". How does it begin?',
    check: (a) => ok(/this life is what you make it/i.test(a), 'expected "This life is what you make it"'),
  },
];
