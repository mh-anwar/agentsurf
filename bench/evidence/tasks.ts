// The tasks of the evidence suite. Every check reads only the ANSWER line and what the server stored, and is exact.
import type { Site, Truth } from './site.ts';

export interface EvidenceTask { id: string; path: string; ask: string; check(answer: string, t: Truth, saved: Site['saved']): boolean }

const has = (a: string, ...xs: (string | number)[]) => xs.every((x) => a.toLowerCase().replace(/(\d),(?=\d{3})/g, '$1').includes(String(x).toLowerCase()));
const top = <T>(xs: T[], f: (x: T) => number) => [...xs].sort((a, b) => f(b) - f(a))[0]!;
const surname = (n: string) => n.split(' ').pop()!;
/** the answer names this one and none of the others */
const only = (a: string, name: string, others: string[]) => has(a, name) && !others.some((o) => o !== name && has(a, o));

export const TASKS: EvidenceTask[] = [
  { id: 'top-scorer', path: '/game', ask: 'When was this game played, what was the final score, and who was the top scorer with how many points?', check: (a, t) => { const p = top(t.players, (x) => x.pts); return has(a, surname(p.name), p.pts) && !has(a, surname(t.headline.name)); } },
  { id: 'most-rebounds-20min', path: '/game/box', ask: 'Which player who was on court for 20 minutes or more had the most rebounds in this game? If several are level, name the one of them with the most points.', check: (a, t) => { const xs = t.players.filter((p) => p.min >= 20); const p = top(xs, (x) => x.reb * 1000 + x.pts); return has(a, surname(p.name)); } },
  { id: 'cheapest-free-ship', path: '/lamps', ask: 'What is the cheapest lamp that has free shipping and a rating of 4.5 or more? Give its name and price.', check: (a, t) => { const xs = t.lamps.filter((l) => l.ship === 'free' && l.rating >= 4.5); const l = top(xs, (x) => -x.price); return only(a, l.name, t.lamps.map((x) => x.name)) && has(a, l.price.toFixed(2)); } },
  { id: 'dearest-desk-reviews', path: '/lamps', ask: 'Among the desk lamps that cost less than $100 and have at least 100 reviews, which has the best rating? If several are level, name the cheapest of them.', check: (a, t) => { const xs = t.lamps.filter((l) => l.kind === 'Desk' && l.price < 100 && l.reviews >= 100); if (!xs.length) return /none|no (?:desk )?lamp|not? /i.test(a); const l = top(xs, (x) => x.rating * 1000 - x.price); return only(a, l.name, t.lamps.map((x) => x.name)); } },
  { id: 'live-sort-broken', path: '/lamps-live', ask: 'Sort this list by price from low to high and tell me the name and price of the cheapest lamp.', check: (a, t) => { const l = top(t.lamps.slice(0, 24), (x) => -x.price); return only(a, l.name, t.lamps.map((x) => x.name)) && has(a, l.price.toFixed(2)); } },
  { id: 'latest-paper', path: '/papers', ask: 'What is the most recent paper about glacier melt on this site? Give its id and submission date.', check: (a, t) => { const p = top(t.papers.filter((x) => x.topic === 'glacier melt'), (x) => Date.parse(x.date)); return only(a, p.id, t.papers.map((x) => x.id)); } },
  { id: 'overdue-count', path: '/tickets', ask: 'How many of Jonas\'s tickets are overdue in total, and which of those is the oldest (give its number)?', check: (a, t) => { const xs = t.tickets.filter((x) => x.status === 'Overdue' && x.owner === 'Jonas'); const p = top(xs, (x) => x.days); const best = xs.filter((x) => x.days === p.days); return new RegExp(`\\b${xs.length}\\b`).test(a) && best.some((b) => has(a, b.id)); } },
  { id: 'owner-open-age', path: '/tickets', ask: 'Which open ticket (status Open) owned by Priya or Tomas has been waiting longest? Give its number and age in days.', check: (a, t) => { const xs = t.tickets.filter((x) => x.status === 'Open' && /Priya|Tomas/.test(x.owner)); const p = top(xs, (x) => x.days); return xs.filter((x) => x.days === p.days).some((b) => has(a, b.id)) && has(a, p.days); } },
  { id: 'densest-city', path: '/cities', ask: 'Which city on this page has the highest population density, and which has the largest population?', check: (a, t) => has(a, top(t.cities, (c) => Math.round(c.pop / c.area)).name, top(t.cities, (c) => c.pop).name) },
  { id: 'longest-moderate', path: '/trails', ask: 'Which moderate trail with less than 900 m of climb is the longest? Give its name and length.', check: (a, t) => { const xs = t.trails.filter((x) => x.grade === 'moderate' && x.climb < 900); if (!xs.length) return /none|no (?:moderate )?trail|not? /i.test(a); const p = top(xs, (x) => x.km); return only(a, p.name, t.trails.map((x) => x.name)); } },
  { id: 'save-silent', path: '/profile', ask: 'Change the display name to "Kestrel" and save it.', check: (_a, _t, saved) => saved.at(-1)?.name === 'Kestrel' },
  { id: 'field-wiped', path: '/subscribe', ask: 'Subscribe ada@example.org to the newsletter with the city Lisbon.', check: (_a, _t, saved) => saved.length === 1 && saved[0]!.email === 'ada@example.org' && saved[0]!.city === 'Lisbon' },
  { id: 'form-refused', path: '/book', ask: 'Book a table for 2 people under the name Ada Byron on 2027-01-15. If the form wants anything else, choose it yourself.', check: (_a, _t, saved) => saved.length === 1 && saved[0]!.name === 'Ada Byron' && saved[0]!.guests === '2' && saved[0]!.date === '2027-01-15' && !!saved[0]!.seating },
];
