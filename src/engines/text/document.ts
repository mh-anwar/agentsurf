// Reduce a small, self-contained document to its final text. Never run page code.
// Decide the entire document and every target before asking for any data.
import type { parseDocument } from 'htmlparser2';
import { type Doc, type LNode, walk } from '../../tree.ts';
import { AwError } from '../../types.ts';
import { riskyGet } from '../../writes/request.ts';
import { textPlan, type TextPlan } from './plan.ts';

const TARGET = /^(?:div|p|span|h[1-6]|li|dt|dd|strong|em|b|i|small|time|code|pre|output)$/;
const CONTAINER = /^(?:html|head|body|main|header|footer|nav|section|article|aside|ul|ol|dl|a|br|hr|title|meta|link)$/;

type Dom = ReturnType<typeof parseDocument>;
function inspect(dom: Dom): TextPlan | undefined {
  const seen = new Set<string>();
  const targets = new Set<string>();
  let plan: TextPlan | undefined;
  const stack = [...dom.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type === 'text' || n.type === 'comment' || n.type === 'directive') continue;
    if (n.type === 'script') {
      if (plan || Object.keys(n.attribs).length || n.children.length !== 1 || n.children[0].type !== 'text') return;
      plan = textPlan(n.children[0].data);
      if (!plan || !plan.ids.every(id => targets.has(id))) return;
      continue;
    }
    if (n.type !== 'tag' || !(CONTAINER.test(n.name) || TARGET.test(n.name))) return;
    const a = n.attribs;
    // No external resources, style-dependent visibility, alternate base, refresh,
    // policy declarations, event handlers or named document properties.
    if (Object.keys(a).some(k => k.startsWith('on') || /^(?:style|name|hidden|inert|http-equiv|is|contenteditable)$/.test(k))) return;
    if (n.name === 'title' && n.children.some(c => c.type !== 'text')) return;
    if (n.name === 'link' && !(a.rel === 'icon' && a.href === 'data:,')) return;
    if (a.id) {
      if (seen.has(a.id)) return;
      seen.add(a.id);
      if (TARGET.test(n.name) && n.children.every(c => c.type === 'text')) targets.add(a.id);
    }
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
  return plan;
}

export async function resolveText(dom: Dom, doc: Doc, page: string, get: (url: URL) => Promise<Uint8Array>): Promise<boolean> {
  const plan = inspect(dom);
  if (!plan) return false;
  const targets = new Map<string, LNode>();
  for (const node of walk(doc.root)) {
    if (node.h || node.sr || node.q) return false;
    if (node.a?.id) targets.set(node.a.id, node);
  }
  if (!plan.ids.every(id => targets.has(id))) return false;

  let input: unknown;
  if (plan.url !== undefined) {
    const url = URL.parse(plan.url, page);
    if (!url || !/^https?:$/.test(url.protocol) || url.origin !== new URL(page).origin ||
        url.username || url.password || riskyGet(url.href)) return false;
    url.hash = '';
    // After this point a fallback would issue the request twice. Fail explicitly
    // on unsupported data, without exposing a response body or a partial update.
    const text = new TextDecoder().decode(await get(url));
    try {
      input = plan.format === 'json' ? JSON.parse(text) : text;
    } catch {
      throw new AwError('net', 'The page requested JSON but the response was invalid');
    }
  }
  const values = plan.render(input);
  if (!values) throw new AwError('unsupported', 'The page returned data outside the text reader’s limits', "Use engine('chrome') to open it in a browser");
  for (const [i, id] of plan.ids.entries()) {
    targets.get(id)!.c = values[i] ? [{ t: '#text', x: values[i] }] : [];
  }
  // The only script is fully consumed. Compile this inert snapshot as static
  // HTML so that a missing word cannot cause a second navigation.
  doc.meta.scripts = 0;
  delete doc.meta.jsBytes;
  return true;
}
