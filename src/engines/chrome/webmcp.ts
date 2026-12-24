// WebMCP inside the page: one adapter over the names in use, so nothing else needs to know them.
//
//   window.toolManager + ToolSource    the draft of 2026-12-24 (no browser ships it yet)
//   document.modelContext              Chromium 159, on pages with an origin-trial token: getTools(), executeTool()
//   navigator.modelContext             the first name; Chromium no longer has it. Where it is missing the shim provides
//                                      it, because sites still look for it, and keeps what they register
//
// Tools are read through the page's own interface; the shim's list is the fallback. Everything here is page content: a
// page can put anything in it, so src/webmcp.ts cleans and bounds it once more outside the page.

/** How long an open waits for tools of a page that is about to register them, and how long tools() and call() do. */
export const LOOK_OPEN_MS = 800;
export const LOOK_ASKED_MS = 5000;

/** What the adapter answers (JSON): the tools' names, or that some are expected and not there yet. */
export interface ToolLook {
  names: string[];
  soon?: boolean;
}

/**
 * Runs in the page's MAIN world, at document start and again (harmlessly) before tools() and call(). Self-contained: it
 * is sent as source text.
 */
export function webmcpAdapter(win: any): any {
  const key = win.Symbol.for('agentsurf.webmcp');
  if (win[key]) return win[key];
  const doc = win.document;
  const nav = win.navigator;
  const reg = new win.Map(); // what was registered through the old name
  let touched = false; // a script asked for the old name: tools may follow
  let source: any; // the draft's list; it fills in a moment after it is made, so it is made early

  const keep = (t: any) => {
    try {
      if (t && typeof t.name === 'string' && typeof t.execute === 'function') reg.set(t.name, t);
    } catch {}
  };
  const drop = (n: any) => {
    try {
      reg.delete(typeof n === 'string' ? n : n && n.name);
    } catch {}
  };
  const all = (c: any) => {
    reg.clear();
    try {
      for (const t of (c && c.tools) || []) keep(t);
    } catch {}
  };
  // registerTool(tool, { signal }): the signal takes the tool back
  const add = (t: any, o?: any) => {
    keep(t);
    try {
      o?.signal?.addEventListener('abort', () => drop(t), { once: true });
    } catch {}
  };
  const seen: Record<string, (a: any, o?: any) => void> = { registerTool: add, unregisterTool: drop, provideContext: all, clearContext: () => reg.clear() };
  try {
    const mc = nav && nav.modelContext;
    if (mc) {
      for (const m of Object.keys(seen)) {
        const orig = mc[m];
        if (typeof orig !== 'function') continue;
        mc[m] = function (this: any, ...a: any[]) {
          seen[m](a[0], a[1]);
          return orig.apply(this, a);
        };
      }
    } else if (nav) {
      const api = {
        registerTool(t: any, o?: any) {
          add(t, o);
          return { unregister: () => drop(t) };
        },
        unregisterTool: drop,
        provideContext: all,
        clearContext: () => reg.clear(),
      };
      Object.defineProperty(nav, 'modelContext', {
        configurable: true,
        get() {
          touched = true;
          return api;
        },
        // a polyfill that brings its own takes the place of ours
        set(v: any) {
          Object.defineProperty(nav, 'modelContext', { value: v, configurable: true, writable: true });
        },
      });
    }
  } catch {}

  const sleep = (ms: number) => new Promise<any>((r) => win.setTimeout(r, ms));
  const draft = () => {
    try {
      if (!source && win.toolManager && typeof win.ToolSource === 'function') source = new win.ToolSource(win);
    } catch {}
    return source;
  };
  draft();

  /** the interfaces that list their tools themselves */
  const lists = (): any[] => {
    const out: any[] = [];
    const own = touched;
    for (const get of [() => win.toolManager, () => doc.modelContext, () => nav.modelContext]) {
      try {
        const m = get();
        if (m && typeof m.getTools === 'function' && !out.includes(m)) out.push(m);
      } catch {}
    }
    touched = own; // our own look does not count
    return out;
  };

  /** Chromium 159 takes the arguments as an object, builds before it took them as JSON; it refuses the wrong one before running anything. */
  const execute = async (mc: any, t: any, args: any, signal: any) => {
    try {
      return await mc.executeTool(t, args, { signal });
    } catch (e: any) {
      if (/^Failed to execute 'executeTool' on '\w+': parameter 2\b/.test(String(e && e.message))) return mc.executeTool(t, JSON.stringify(args), { signal });
      throw e;
    }
  };

  /** every tool once, by name: the page's own list first, then what the shim kept */
  const tools = async (): Promise<Map<string, { t: any; run: (args: any, signal: any) => any }>> => {
    const out = new Map<string, { t: any; run: (args: any, signal: any) => any }>();
    const put = (l: any, run: (t: any) => (args: any, signal: any) => any) => {
      try {
        for (const t of l || []) {
          if (out.size >= 200) return;
          const name = t && t.name;
          if (typeof name === 'string' && name && !out.has(name)) out.set(name, { t, run: run(t) });
        }
      } catch {}
    };
    const src = draft();
    if (src) put(src.tools, (t) => (a, signal) => t.execute(a, { signal }));
    for (const mc of lists()) {
      if (typeof mc.executeTool !== 'function') continue;
      try {
        put(await Promise.race([mc.getTools(), sleep(1000)]), (t) => (a, signal) => execute(mc, t, a, signal));
      } catch {}
    }
    put(reg.values(), (t) => (a, signal) => t.execute(a, { signal, requestUserInteraction: async (f: any) => (typeof f === 'function' ? f() : undefined) }));
    return out;
  };

  /**
   * Is it worth waiting for tools? Only when a script asked for the old name, or the browser gives this page the
   * interface and the page mentions it. (Today the browser gives it only to pages with a trial token; the second half
   * keeps ordinary pages free once every page has it.)
   */
  const expected = () => touched || published();
  const published = () => {
    if (!draft() && !lists().length) return false;
    try {
      if (doc.querySelector('meta[http-equiv="origin-trial" i]')) return true;
      for (const s of doc.scripts) if (!s.src && /\b(?:modelContext|toolManager)\b/.test(s.textContent)) return true;
    } catch {}
    return false;
  };

  const until = async (ms: number, done: (m: Map<string, any>) => boolean) => {
    let m = await tools();
    if (done(m) || !expected()) return m;
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await sleep(50);
      const n = await tools();
      // tools are registered one after the other: done when a look finds no more than the one before
      if (done(n) && n.size === m.size) return n;
      m = n;
    }
    return m;
  };

  const api = {
    /** names only, '' for a page that has none; `soon` when the page brings code for them that has not run yet */
    async look(ms: number): Promise<string> {
      const m = await until(ms, (x) => x.size > 0);
      if (!m.size) return published() ? '{"names":[],"soon":true}' : '';
      return JSON.stringify({ names: [...m].filter(([, x]) => !(x.t.annotations && (x.t.annotations.debugging === true || x.t.annotations.audienceHint === 'developer'))).map(([n]) => n.slice(0, 200)) });
    },
    /** what each tool says about itself; `name` waits for that one */
    async list(ms: number, name?: string): Promise<string> {
      const m = await until(ms, (x) => (name ? x.has(name) : x.size > 0));
      return JSON.stringify(
        [...m.values()].map(({ t }) => {
          const o: any = { name: t.name, description: '', schema: null, hints: null };
          try {
            const nl = t.naturalLanguageProperties || t;
            // first: a schema that does not parse must not hide that the tool calls itself consequential
            if (nl.annotations) o.hints = { ...JSON.parse(JSON.stringify(nl.annotations)) };
            o.description = String(nl.description || '').slice(0, 4000);
            const s = typeof nl.inputSchema === 'string' ? JSON.parse(nl.inputSchema) : nl.inputSchema;
            if (s && JSON.stringify(s).length <= 40000) o.schema = s;
          } catch {}
          // an interface object has its annotations behind getters
          try {
            const a = t.annotations;
            if (a) for (const k of ['consequentialHint', 'destructiveHint', 'effectHint', 'audienceHint', 'debugging']) if (a[k] !== undefined) (o.hints ??= {})[k] = a[k];
          } catch {}
          return o;
        }),
      );
    },
    /** run one: {ok, value} with the answer as text, or {ok: false, error} in the page's words */
    async call(name: string, args: any): Promise<string> {
      const hit = (await tools()).get(name);
      if (!hit) return JSON.stringify({ ok: false, gone: true });
      const stop = new win.AbortController();
      const late = Symbol();
      try {
        const v = await Promise.race([hit.run(args, stop.signal), sleep(13_000).then(() => late)]);
        if (v === late) {
          stop.abort();
          return JSON.stringify({ ok: false, late: true });
        }
        const text = typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v);
        return JSON.stringify({ ok: true, value: String(text).slice(0, 400_000) });
      } catch (e: any) {
        return JSON.stringify({ ok: false, error: String((e && e.message) || e).slice(0, 2000) });
      }
    },
  };
  try {
    Object.defineProperty(win, key, { value: api });
  } catch {}
  return api;
}

/** Main-world expression for the engine's own look after a page is read. */
export const lookExpr = (ms: number): string => `(a=>a?a.look(${ms}):'')(self[Symbol.for('agentsurf.webmcp')])`;

/** Main-world expression for tools() and call(): also works in a tab that was open before agentsurf came. */
export const adapterExpr = (method: 'list' | 'call', ...args: unknown[]): string => `(${webmcpAdapter.toString()})(self).${method}(${args.map((a) => JSON.stringify(a) ?? 'undefined').join(',')})`;
