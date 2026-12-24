// How the words an agent writes for a control are compared with the names the page gives its controls. Pages and models
// spell the same name differently (curly quotes, accents, "&", "E-mail"), and agents copy names out of the page view
// with its brackets and numbers; none of that should cost a call. What is really another name must stay another name.

const MARKS = /[\u0300-\u036f\u200b-\u200f\u2060\ufeff]/g;

const spelled = (s: string): string =>
  s
    .normalize('NFD')
    .replace(MARKS, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’‛′`´]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[\s_\-\u2010-\u2015\u2212]+/g, ' ')
    .trim();

/** Lower case, one space between words, no accents, straight quotes and plain dashes. A name that is only a dash (the minus of a quantity) is "-". */
export const norm = (s: string): string => spelled(s) || (/^\s*[-\u2010-\u2015\u2212]\s*$/.test(s) ? '-' : '');

/** norm() without punctuation, "&" and "e-mail" written out: "Women's Fiction" and "Womens fiction" are one name. */
export const loose = (s: string): string =>
  norm(s)
    .replace(/&/g, ' and ')
    // fetch() is not Fetch
    .replace(/\(\)/g, ' $() ')
    .replace(/(?<=\p{L})'(?=\p{L})/gu, '')
    .replace(/[^\p{L}\p{N}+#$€£%]+/gu, ' ')
    .replace(/\be mail\b/g, 'email')
    .trim();

const LATIN = /[\p{Script=Latin}\p{N}]/u;
/** `at` stands between two letters of one word (or digits of one number); scripts without spaces have no such place */
const inside = (s: string, at: number): boolean => at > 0 && at < s.length && LATIN.test(s[at - 1]) && LATIN.test(s[at]) && /\p{N}/u.test(s[at - 1]) === /\p{N}/u.test(s[at]);

/**
 * How well a control's name answers to what the agent wrote: 101 letter for letter, 100 the very name, 99 and 97 but for accents and
 * punctuation, 70 it starts with
 * those words, 50 it contains them, 35 it has all of them somewhere; a little less when the last word goes on ("licence"
 * for "licences"). 80 to 68: but for a plural or an article. PART: only inside another word ("men" in "Women"). 0: another name.
 */
export function nameScore(name: string, want: string): number {
  const l = norm(name);
  const w = norm(want);
  if (!w || !l) return 0;
  if (name.trim() === want.trim()) return 101;
  // two names that differ in a dash or a quote only are two names, when both are there
  if (plainer(name) === plainer(want)) return 100;
  if (l === w) return 99;
  const ll = loose(name);
  const lw = loose(want);
  // "log in" and "Login"
  if (lw && (ll === lw || ll.replace(/ /g, '') === lw.replace(/ /g, ''))) return 97;
  // "Cart (2)": how many there are is not part of what it is called
  const counted = /^(.*\S)\s*[([]\s*\d[\d.,]*\s*[km]?\+?\s*[)\]]$/is.exec(name);
  if (counted && lw && loose(counted[1]) === lw) return 96;
  const words = lw.split(' ').filter((x, i, all) => !ARTICLE.test(x) || all.length === 1);
  const have = ll.split(' ').filter((x) => !ARTICLE.test(x));
  const plain = have.map(single).join(' ');
  if (plain && plain === words.map(single).join(' ')) return have.length === ll.split(' ').length && words.length === 1 ? 80 : have.join(' ') === words.join(' ') ? 68 : 70;
  const within = (a: string, b: string): number => {
    let best = 0;
    for (let i = a.indexOf(b); i >= 0; i = a.indexOf(b, i + 1)) {
      const cut = inside(a, i + b.length);
      // "men" is not a short way to write "women" or "menu", nor "light" one for "lighthouse"
      if (inside(a, i) || (cut && !b.includes(' ') && !/^(?:e?s|e?d|r|er|ing|ly|al)(?!\p{L})/u.test(a.slice(i + b.length)))) {
        best = Math.max(best, PART);
        continue;
      }
      best = Math.max(best, (i === 0 ? 70 : 50) - (cut ? 4 : 0));
    }
    return best;
  };
  let s = Math.max(within(l, w), lw.length > 1 ? within(ll, lw) : 0);
  // os.stat goes on in os.stat_result, as "licence" does in "licences"
  if (s === 70 && /_/.test(name) && !/_/.test(want) && name.toLowerCase().startsWith(want.toLowerCase() + '_')) s = 66;
  if (s > PART) return s;
  // a number belongs to the word before it: "Python 2" is not in "Python :: Free Threading :: 2"
  const bound = words.every((x, i) => !i || !/^\d+$/.test(x) || ` ${plain} `.includes(` ${single(words[i - 1])} ${x} `));
  return words.length > 1 && bound && words.every((x) => (LATIN.test(x) ? have.some((h) => h === x || (x.length > 3 && h.startsWith(x))) : ll.includes(x))) ? 35 : s;
}

/** The score of words that only stand inside another word: no answer to an agent's click, still one to a saved test's. */
export const PART = 30;

const plainer = (s: string): string => s.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
const ARTICLE = /^(?:a|an|the)$/;
const single = (w: string): string => (w.length > 3 ? w.replace(/(?<!s)s$/, '') : w);

/** `[Label]12`, `{Label="value"}12`, `[Label ✓]`: a name copied from the page view with its notation. */
export function pasted(target: string): { name: string; n?: number } | undefined {
  const m = /^\s*([[{])(.*)([\]}])\s*(\d{1,6})?\s*$/s.exec(target);
  if (!m || (m[1] === '[') !== (m[3] === ']')) return undefined;
  let name = m[2].replace(/^\[[x ]?\]\s*/i, '').replace(/\s*[✓▾]\s*$/, '');
  if (m[1] === '{') name = name.replace(/(?:="[^]*"|:\s[^]*\|[^]*)$/, '');
  name = name.trim();
  return name ? { name, n: m[4] ? Number(m[4]) : undefined } : undefined;
}

const ROLE = 'button|link|tab|check ?box|radio(?: button)?|input|text ?box|text field|search field|field|box|icon|menu|drop ?down|filter|option|page|book|article';
/** 'Sign in button' or 'the Sign in link' on a control named "Sign in": the name without the word for what it is. */
export function withoutRole(target: string): string | undefined {
  const t = norm(target);
  const s = t.replace(/^the /, '').replace(new RegExp(` (?:${ROLE})$`), '').replace(new RegExp(`^(?:${ROLE}) (?=\\S)`), '');
  return s && s !== t ? s : undefined;
}

/** A long name the page view or the page itself cut short ("Asus VivoBook…") against the full one, either way round. */
export function cutShort(name: string, want: string): boolean {
  const stem = (s: string): string | undefined => {
    const m = /^(.{12,}?)\s*(?:…|\.\.\.)$/s.exec(s.trim());
    return m ? norm(m[1]) : undefined;
  };
  const a = stem(name);
  const b = stem(want);
  return (!!a && norm(want).startsWith(a)) || (!!b && (norm(name).startsWith(b) || (!!a && a.startsWith(b))));
}

const GENERIC = new Set('a an the this your for in of on to and or site website web page here docs documentation enter type search find query keyword keywords term terms input text box bar field form main q'.split(' '));
/** 'Search box', 'Enter a query', 'Search <this site>', 'form': the field meant is simply the one to search or type in. */
export function anyField(target: string, host = ''): boolean {
  const site = host.toLowerCase().split('.');
  return loose(target).split(' ').every((x) => GENERIC.has(x) || site.includes(x));
}

/** How alike two names are (0 to 1), for "Closest:"; a word few names share counts for more. */
export function likeness(name: string, want: string, rare: (word: string) => number): number {
  const have = loose(name).split(' ');
  let got = 0;
  let all = 0;
  for (const w of new Set(loose(want).split(' '))) {
    if (!w) continue;
    const v = rare(w) * (w.length < 3 ? 0.3 : 1);
    all += v;
    if (have.includes(w)) got += v;
    else if (w.length > 3 && have.some((h) => h.length > 3 && h.slice(0, 4) === w.slice(0, 4))) got += v * 0.6;
  }
  return all ? got / all : 0;
}
