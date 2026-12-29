// HTML parsing and serialization. Like the other installers, this entire function travels
// into the page. In particular, entity decoding crosses the realm boundary only for '&'.
export function installParser(win: any, host: any, K: any): void {
  const { S, HTML, SVG, append, attrOf, stateOf } = K;
  const { tag: T, ns: N, parent: P, first: F, next: X, last: L, data: D, attrs: A } = S;
  const MATH = 'http://www.w3.org/1998/Math/MathML';
  const XML = 'http://www.w3.org/XML/1998/namespace';
  const XMLNS = 'http://www.w3.org/2000/xmlns/';
  const XLINK = 'http://www.w3.org/1999/xlink';
  const words = (s: string) => new Set(s.split(' '));
  const voids = words('area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr');
  const raw = words('script style xmp iframe noembed noframes noscript plaintext');
  const headTags = words('base basefont bgsound link meta noframes script style template title');
  const formatting = words('a b big code em font i nobr s small strike strong tt u');
  const blocks = words(
    'address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul',
  );
  const headings = words('h1 h2 h3 h4 h5 h6');
  const objects = words('applet marquee object');
  const special = words(
    'address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp',
  );
  const boundaries = words('applet caption html table td th marquee object template');
  const tableParts = words('caption col colgroup tbody td tfoot th thead tr');
  const groups = words('tbody thead tfoot');
  const fosterTags = words('table tbody thead tfoot tr');
  const breakout = words(
    'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var',
  );
  const mathText = words('mi mo mn ms mtext');
  const svgPoints = words('foreignObject desc title');
  const cases = (s: string) => new Map(s.split(' ').map((k) => [k.toLowerCase(), k]));
  const svgTags = cases(
    'altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform clipPath feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef linearGradient radialGradient textPath',
  );
  const svgAttrs = cases(
    'attributeName attributeType baseFrequency baseProfile calcMode clipPathUnits diffuseConstant edgeMode filterUnits glyphRef gradientTransform gradientUnits kernelMatrix kernelUnitLength keyPoints keySplines keyTimes lengthAdjust limitingConeAngle markerHeight markerUnits markerWidth maskContentUnits maskUnits numOctaves pathLength patternContentUnits patternTransform patternUnits pointsAtX pointsAtY pointsAtZ preserveAlpha preserveAspectRatio primitiveUnits refX refY repeatCount repeatDur requiredExtensions requiredFeatures specularConstant specularExponent spreadMethod startOffset stdDeviation stitchTiles surfaceScale systemLanguage tableValues targetX targetY textLength viewBox viewTarget xChannelSelector yChannelSelector zoomAndPan',
  );
  const space = (c: number) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
  const letter = (c: number) => (c | 32) >= 97 && (c | 32) <= 122;
  const normal = (s: string) => (s.includes('\r') ? s.replace(/\r\n?/g, '\n') : s);
  const clean = (s: string) => (s.includes('\0') ? s.replaceAll('\0', '�') : s);
  const lower = (s: string) => (/[^\x00-\x7f]/.test(s) ? s.replace(/[A-Z]/g, (c) => c.toLowerCase()) : s.toLowerCase());
  const decode = (s: string, attr = false) => (s.includes('&') ? host.entities(s, attr) : s);
  const point = (e: any) =>
    e[N] === SVG
      ? svgPoints.has(e[T])
      : e[N] === MATH && e[T] === 'annotation-xml' && /^(text\/html|application\/xhtml\+xml)$/i.test(attrOf(e, 'encoding'));
  const foreignBoundary = (e: any) => (e[N] === SVG ? svgPoints.has(e[T]) : e[N] === MATH && (mathText.has(e[T]) || e[T] === 'annotation-xml'));
  const isSpecial = (e: any) => (e[N] === HTML ? special.has(e[T]) : foreignBoundary(e));
  const record = (name: string, v: string, ns: string | null = null, pre: string | null = null, local = name) => ({
    name,
    v,
    ns,
    pre,
    local,
    node: null,
  });
  type Attr = ReturnType<typeof record>;
  const empty: Attr[] = [];
  function attributes(el: any, attrs: Attr[], merge = false) {
    for (const a of attrs) {
      if (merge) {
        if (attrOf(el, a.name) === null) K.setAttr(el, a.name, a.v);
        continue;
      }
      if (el[N] !== HTML) {
        let k = a.name;
        if (el[N] === SVG) k = svgAttrs.get(k) || k;
        else if (k === 'definitionurl') k = 'definitionURL';
        a.name = a.local = k;
        if (k === 'xmlns') a.ns = XMLNS;
        else if (/^(?:xlink:(?:actuate|arcrole|href|role|show|title|type)|xml:(?:base|lang|space)|xmlns:xlink)$/.test(k)) {
          [a.pre, a.local] = k.split(':');
          a.ns = a.pre === 'xml' ? XML : a.pre === 'xmlns' ? XMLNS : XLINK;
        }
      }
      el[A].push(a);
      if (el[N] === HTML && a.name.startsWith('on')) K.setHandler(el, a.name.slice(2), a.v);
    }
  }
  // The stack has a permanent document/fragment sentinel. A fragment's context
  // participates in mode selection and foreign content, never in actual insertion.
  const quotaError = () => new win.DOMException('HTML parser budget exceeded', 'QuotaExceededError');

  class Parser {
    doc: any;
    context: any;
    hooks: any;
    input: string;
    pos = 0;
    stack: any[];
    active: any[] = [];
    templates: string[] = [];
    paragraphs = 0;
    head: any;
    form: any;
    mode = '';
    phase = 'beforeHtml';
    allowShadow = true;
    frames = true;
    foster = false;
    rawTag = '';
    skipLF = false;
    blocked = false;
    done = false;
    depth = 0;
    tokens = 0;
    constructor(doc: any, html: string, hooks: any, context?: any) {
      this.doc = doc;
      this.hooks = hooks;
      this.input = normal(html);
      this.context = context;
      this.stack = [context ? doc.createDocumentFragment() : doc];
      if (context) {
        this.phase = 'body';
        this.frames = false;
        if (context[N] === HTML) {
          const t = context[T];
          if (raw.has(t) || t === 'textarea' || t === 'title') this.rawTag = t;
          if (t === 'template') this.templates.push('template');
          if (t === 'html') this.phase = 'beforeHead';
        }
        for (let p = context; p; p = p[P])
          if (p[T] === 'form' && p[N] === HTML) {
            this.form = p;
            break;
          }
        this.reset();
      } else stateOf(doc).quirks = true;
    }
    get top() {
      return this.stack[this.stack.length - 1];
    }
    get current() {
      return (this.stack.length === 1 && this.context) || this.top;
    }
    run() {
      if (!this.depth) this.pump(true);
    }
    close() {
      this.run();
    }
    resume() {
      this.blocked = false;
      this.pending += this.deferred;
      this.deferred = '';
      this.run();
    }
    // Each nested parser invocation sees only its write, not the unread network
    // stream. Carry an unfinished token (or a blocked remainder) to the next call.
    pending = '';
    deferred = '';
    write(text: string) {
      const tail = this.input.slice(this.pos);
      this.input = this.pending + normal(String(text));
      this.pos = 0;
      this.pending = '';
      const paused = this.blocked;
      this.blocked = false;
      this.pump(false);
      if (this.blocked) this.deferred += this.input.slice(this.pos);
      else this.pending += this.input.slice(this.pos);
      this.blocked ||= paused;
      this.input = tail;
      this.pos = 0;
    }
    pump(final: boolean) {
      if (this.blocked) return;
      this.depth++;
      while (!this.blocked) {
        if (this.pending) {
          this.input = this.pending + this.input.slice(this.pos);
          this.pos = 0;
          this.pending = '';
        }
        if (this.pos >= this.input.length) break;
        if (!this.token(final)) break;
      }
      this.depth--;
      if (final && !this.blocked && !this.depth && !this.done) {
        if (this.rawTag && this.stack.length > 1) {
          const el = this.pop();
          if (el[T] === 'script') stateOf(el).started = true;
        }
        while (this.templates.length && !this.context) {
          const previous = this.templates.length;
          this.tag('template', true, empty, false);
          if (this.templates.length === previous) break;
        }
        if (!this.context) this.prepare('EOF', false);
        this.done = true;
        // Retain html/body as the append point for late document.write.
        while (this.stack.length > 1 && !['html', 'body'].includes(this.top[T])) this.pop();
        if (!this.context && this.doc.body) this.stack = [this.doc, this.doc.documentElement, this.doc.body];
        this.rawTag = '';
        this.mode = '';
        this.active.length = 0;
        this.hooks?.end?.();
      }
    }
    token(final: boolean): boolean {
      if (++this.tokens > 3_000_000 || this.stack.length > 4096) throw quotaError();
      const s = this.input,
        start = this.pos,
        n = s.length;
      let i = start;
      if (this.skipLF) {
        this.skipLF = false;
        if (s.charCodeAt(i) === 10) {
          this.pos++;
          return true;
        }
      }
      if (this.rawTag) {
        const tag = this.rawTag;
        let end = -1,
          escaped = 0;
        if (tag !== 'plaintext' && (!this.context || this.stack.length > 1))
          for (let j = s.indexOf('<', i); j >= 0; j = s.indexOf('<', j + 1)) {
            if (tag === 'script') {
              if (escaped && s.slice(i, j).includes('-->')) escaped = 0;
              i = j;
              if (escaped === 0 && s.startsWith('<!--', j)) escaped = 1;
              if (escaped === 1 && /^<script[\s/>]/i.test(s.slice(j, j + 8))) {
                escaped = 2;
                i = j;
                continue;
              }
            }
            if (s.charCodeAt(j + 1) !== 47 || s.slice(j + 2, j + 2 + tag.length).toLowerCase() !== tag) continue;
            const c = s.charCodeAt(j + 2 + tag.length);
            if (c !== 62 && c !== 47 && !space(c)) continue;
            if (escaped === 2) {
              escaped = 1;
              i = j;
              continue;
            }
            end = j;
            break;
          }
        if (end < 0) {
          end = n;
          if (!final && tag !== 'plaintext') {
            const last = s.lastIndexOf('<');
            if (last >= start && ('</' + tag).startsWith(s.slice(last).toLowerCase())) end = last;
            if (end === n && (tag === 'textarea' || tag === 'title')) {
              const amp = s.lastIndexOf('&');
              if (amp >= start && /^&(?:#x?[\da-f]*|[a-z\d]*)$/i.test(s.slice(amp))) end = amp;
            }
            if (end === start) return false;
          }
        }
        if (end > start) {
          let text = clean(s.slice(start, end));
          if (tag === 'title' || tag === 'textarea') text = decode(text);
          this.pos = end;
          this.text(text);
          return true;
        }
      }
      if (s.charCodeAt(i) !== 60) {
        i = s.indexOf('<', start);
        if (i < 0) i = n;
        if (!final && i === n) {
          const amp = s.lastIndexOf('&');
          if (amp >= start && /^&(?:#x?[\da-f]*|[a-z\d]*)$/i.test(s.slice(amp))) i = amp;
          if (i === start) return false;
        }
        this.pos = i;
        const text = decode(s.slice(start, i));
        if (
          this.phase === 'body' &&
          !this.mode &&
          !this.frames &&
          this.current[N] === HTML &&
          !text.includes('\0') &&
          (!this.active.length || this.active[this.active.length - 1] === this.top)
        )
          this.text(text);
        else this.characters(text);
        return true;
      }
      i++;
      const end = s.charCodeAt(i) === 47;
      if (end) i++;
      if (!letter(s.charCodeAt(i))) {
        if (i === n && !final) return false;
        if (s.startsWith('<!--', start)) {
          const re = /--!?>/g;
          re.lastIndex = start + 4;
          const m = re.exec(s);
          let j = m ? m.index : n;
          if (s[start + 4] === '>' || s.startsWith('->', start + 4)) {
            j = start + 4;
            this.pos = s.indexOf('>', j) + 1;
          } else if (!m) {
            if (!final) return false;
            this.pos = n;
            if (s.endsWith('--!')) j -= 3;
            else if (s.endsWith('--')) j -= 2;
            else if (s.endsWith('-')) j--;
          } else this.pos = re.lastIndex;
          this.comment(clean(s.slice(start + 4, j)));
          return true;
        }
        if (s.startsWith('<![CDATA[', start) && this.current[N] && this.current[N] !== HTML) {
          const j = s.indexOf(']]>', i + 8);
          if (j < 0 && !final) return false;
          this.pos = j < 0 ? n : j + 3;
          this.characters(s.slice(i + 8, j < 0 ? n : j));
          return true;
        }
        if (end && s[i] === '>') {
          this.pos = i + 1;
          return true;
        }
        if (s[i] === '!' || s[i] === '?' || (end && i < n)) {
          let j = s.indexOf('>', i);
          if (j < 0) {
            if (!final) return false;
            j = n;
          }
          this.pos = Math.min(n, j + 1);
          if (!end && s.slice(i, i + 8).toLowerCase() === '!doctype') this.doctype(clean(s.slice(i + 8, j)));
          else this.comment(clean(s.slice(i + Number(!end && s[i] === '!'), j)));
          return true;
        }
        this.pos = i;
        this.characters(s.slice(start, i));
        return true;
      }
      const begin = i;
      let c: number;
      let adjust = false;
      while (i < n && (c = s.charCodeAt(i)) !== 62 && c !== 47 && !space(c)) {
        if (c === 0 || (c >= 65 && c <= 90)) adjust = true;
        i++;
      }
      let tag = s.slice(begin, i);
      if (adjust) tag = lower(clean(tag));
      let attrs = empty,
        self = false;
      while (i < n) {
        c = s.charCodeAt(i);
        if (c === 62) break;
        if (space(c)) {
          i++;
          continue;
        }
        if (c === 47) {
          if (s.charCodeAt(++i) === 62) {
            self = true;
            break;
          }
          continue;
        }
        const a = i;
        adjust = false;
        do {
          if (c === 0 || (c >= 65 && c <= 90)) adjust = true;
          i++;
        } while (i < n && (c = s.charCodeAt(i)) !== 61 && c !== 62 && c !== 47 && !space(c));
        let name = s.slice(a, i);
        if (adjust) name = lower(clean(name));
        while (space(s.charCodeAt(i))) i++;
        let value = '';
        if (s.charCodeAt(i) === 61) {
          i++;
          while (space(s.charCodeAt(i))) i++;
          c = s.charCodeAt(i);
          if (c === 34 || c === 39) {
            const j = s.indexOf(s[i], i + 1);
            if (j < 0) {
              i = n;
              break;
            }
            value = s.slice(i + 1, j);
            i = j + 1;
          } else {
            const b = i;
            while (i < n && (c = s.charCodeAt(i)) !== 62 && !space(c)) i++;
            value = s.slice(b, i);
          }
        }
        if (attrs.length >= 1024) continue; // nobody writes that many
        if (attrs === empty) attrs = [record(name, decode(clean(value), true))];
        else if (!attrs.some((a) => a.name === name)) attrs.push(record(name, decode(clean(value), true)));
      }
      if (i >= n) {
        if (!final) return false;
        this.pos = n;
        return true;
      }
      this.pos = i + 1;
      if (this.rawTag) {
        this.rawTag = '';
        if (this.stack.length > 1) {
          const el = this.pop();
          if (tag === 'script' && !this.context && !stateOf(el).started) {
            stateOf(el).parsing = false;
            if (el[S.on] && this.hooks?.script?.(el)) this.blocked = true;
          }
        }
      } else if (this.phase === 'body' && !this.mode && this.current[N] === HTML) {
        // Avoid the insertion-mode dispatcher for the most frequent in-body tokens.
        const top = this.top;
        if (end && top[T] === tag && (tag === 'div' || tag === 'span' || tag === 'p' || tag === 'section' || tag === 'li')) this.pop();
        else if (end && top[T] === tag && this.active.length && this.active[this.active.length - 1] === top) {
          this.active.pop();
          this.pop();
        } else if (!end && (tag === 'div' || tag === 'p' || tag === 'section')) {
          if (this.paragraphs) this.closeTag('p', 'button');
          this.pushOrdinary(tag, attrs);
        } else if (
          !end &&
          !this.active.length &&
          (tag === 'span' || tag === 'label' || tag === 'a' || tag === 'b' || tag === 'i' || tag === 'strong' || tag === 'em')
        ) {
          const el = this.pushOrdinary(tag, attrs);
          // Text-only inline elements have no intermediate insertion modes.
          // Consume the matching close directly when the spelling is exact.
          const j = s.indexOf('<', i + 1);
          if (
            j >= 0 &&
            s.charCodeAt(j + 1) === 47 &&
            s.charCodeAt(j + 2 + tag.length) === 62 &&
            s.startsWith(tag, j + 2) &&
            this.input === s &&
            this.pos === i + 1
          ) {
            this.pos = j + 3 + tag.length;
            if (j > i + 1) {
              let text = decode(s.slice(i + 1, j));
              if (text.includes('\0')) text = text.replaceAll('\0', '');
              if (this.frames && /[^\t\n\f\r ]/.test(text)) this.frames = false;
              if (text) append(el, this.doc.createTextNode(text));
            }
            this.pop();
          } else if (tag !== 'span' && tag !== 'label') this.active.push(el);
        } else this.tag(tag, end, attrs, self);
      } else this.tag(tag, end, attrs, self);
      return true;
    }
    doctype(s: string) {
      if (this.phase !== 'beforeHtml' || this.doc.doctype) return;
      const d = new win.DocumentType(K.TOKEN, this.doc);
      const m = /^\s*([^\s]*)(?:\s+(public|system)\s*("[^"]*"|'[^']*')(?:\s*("[^"]*"|'[^']*'))?)?\s*$/i.exec(s);
      d.name = lower(m?.[1] ?? s.trim().split(/\s/)[0]);
      if (m?.[2]?.toLowerCase() === 'public') {
        d.publicId = m[3].slice(1, -1);
        d.systemId = m[4]?.slice(1, -1) || '';
      } else d.systemId = m?.[3]?.slice(1, -1) || '';
      stateOf(this.doc).quirks =
        !m ||
        d.name !== 'html' ||
        /^(?:-\/\/w3c\/\/dtd html (?:3|4\.0 frameset|4\.0 transitional)|-\/\/ietf\/\/dtd html|html$)/i.test(d.publicId) ||
        (!m[4] && /^-\/\/w3c\/\/dtd html 4\.01 (?:transitional|frameset)/i.test(d.publicId)) ||
        d.systemId.toLowerCase() === 'http://www.ibm.com/data/dtd/v11/ibmxhtml1-transitional.dtd';
      append(this.doc, d);
    }
    comment(s: string) {
      const target = this.phase === 'afterBody' ? this.stack[1] : this.phase === 'afterHtml' ? this.doc : this.top;
      append(this.content(target), this.doc.createComment(s));
    }
    content(e: any) {
      return e[T] === 'template' && e[N] === HTML ? stateOf(e).destination || K.contentOf(e) : e;
    }
    // Adjusted insertion location, including the last template/table rule.
    place(node: any, target = this.top, text?: string) {
      let ref: any;
      if (this.foster && fosterTags.has(target[T])) {
        const st = this.stack;
        target = st[0];
        for (let i = st.length - 1; i > 0; i--) {
          const e = st[i];
          if (e[N] !== HTML) continue;
          if (e[T] === 'template') {
            target = e;
            break;
          }
          if (e[T] === 'table') {
            if (e[P]) {
              ref = e;
              target = e[P];
            } else target = st[i - 1];
            break;
          }
        }
      }
      target = this.content(target);
      if (text !== undefined) {
        const prev = ref ? ref[S.prev] : target[L];
        if (prev?.nodeType === 3) {
          prev[D] += text;
          K.ver++;
          return;
        }
        node = this.doc.createTextNode(text);
      }
      append(target, node, ref);
    }
    text(s: string) {
      if (s) this.place(null, this.top, s);
    }
    // For non-void HTML in body mode, with no foster parenting or text-mode change.
    pushOrdinary(t: string, attrs: Attr[]) {
      const el = K.create(this.doc, t, HTML, null, true);
      if (attrs.length) attributes(el, attrs);
      append(this.content(this.top), el);
      if (t === 'p') this.paragraphs++;
      this.stack.push(el);
      return el;
    }
    push(t: string, attrs = empty, ns = HTML, self = false) {
      if (t === 'p' && ns === HTML) this.paragraphs++;
      const el = K.create(this.doc, t, ns, null, true);
      if (attrs.length) attributes(el, attrs);
      // a script the parser makes waits for its end tag; one in a <template> runs once it is cloned into the page
      if (t === 'script') stateOf(el)[this.context || !this.hooks ? 'started' : 'parsing'] = true;
      if (t === 'template' && ns === HTML && this.allowShadow) {
        const mode = attrOf(el, 'shadowrootmode')?.toLowerCase(),
          parent = this.top;
        if (
          (mode === 'open' || mode === 'closed') &&
          !parent[S.shadow] && K.canShadow(parent) && !K.shadowDisabled?.(parent)
        ) {
          const root = parent.attachShadow({
            mode, delegatesFocus: attrOf(el, 'shadowrootdelegatesfocus') !== null,
            serializable: attrOf(el, 'shadowrootserializable') !== null, clonable: attrOf(el, 'shadowrootclonable') !== null,
            slotAssignment: attrOf(el, 'shadowrootslotassignment')?.toLowerCase() === 'manual' ? 'manual' : 'named',
          });
          stateOf(root).declared = true;
          stateOf(el).destination = root;
        }
      }
      if (!this.foster && this.top[T] !== 'template' && t !== 'template') append(this.top, el);
      else if (!el[S.state]?.destination) this.place(el);
      if (ns === HTML ? voids.has(t) : self) this.hooks?.popped?.(el);
      else this.stack.push(el);
      if (ns === HTML) {
        if (raw.has(t) || t === 'title' || t === 'textarea') this.rawTag = t;
        if (t === 'pre' || t === 'listing' || t === 'textarea') this.skipLF = true;
      }
      return el;
    }
    pop() {
      const el = this.stack.pop();
      if (el[T] === 'p' && el[N] === HTML) this.paragraphs--;
      this.hooks?.popped?.(el);
      return el;
    }
    through(index: number) {
      while (this.stack.length > index && this.stack.length > 1) this.pop();
    }
    scope(t: string, kind = '') {
      for (let i = this.stack.length - 1; i > 0; i--) {
        const e = this.stack[i],
          k = e[T];
        if (e[N] !== HTML) {
          if (kind !== 'table' && foreignBoundary(e)) break;
          continue;
        }
        if (k === t) return i;
        if (
          kind === 'table'
            ? k === 'table' || k === 'template'
            : boundaries.has(k) || (kind === 'button' && k === 'button') || (kind === 'list' && (k === 'ul' || k === 'ol'))
        )
          break;
      }
      return -1;
    }
    closeTag(t: string, kind = '') {
      if (t === 'p' && !this.paragraphs) return false;
      const i = this.scope(t, kind);
      if (i < 0) return false;
      this.through(i);
      return true;
    }
    reset() {
      this.mode = '';
      for (let i = this.stack.length - 1; i >= 0; i--) {
        const e = i ? this.stack[i] : this.context;
        if (!e || e[N] !== HTML) continue;
        const t = e[T];
        if (t === 'template') {
          this.mode = this.templates.at(-1) ?? 'template';
          return;
        }
        if (
          t === 'select' ||
          t === 'table' ||
          t === 'tr' ||
          t === 'colgroup' ||
          t === 'caption' ||
          groups.has(t) ||
          (i && (t === 'td' || t === 'th'))
        ) {
          this.mode = t;
          return;
        }
        if (t === 'body' || t === 'html' || (t === 'head' && i)) return;
      }
    }
    prepare(t: string, end: boolean, attrs = empty): boolean {
      if (this.phase === 'beforeHtml') {
        if (end && !/^(head|body|html|br)$/.test(t)) return true;
        this.push('html', t === 'html' && !end ? attrs : empty);
        this.phase = 'beforeHead';
        if (t === 'html' && !end) return true;
      }
      if (t === 'html' && !end) {
        if (!this.templates.length && this.stack[1]) attributes(this.stack[1], attrs, true);
        return true;
      }
      if (this.phase === 'beforeHead') {
        if (end && !/^(head|body|html|br)$/.test(t)) return true;
        this.head = this.push('head', t === 'head' && !end ? attrs : empty);
        this.phase = 'head';
        if (t === 'head' && !end) return true;
      }
      if (this.phase === 'head' && !this.templates.length) {
        if (!end && (headTags.has(t) || t === 'noscript')) return false;
        if ((!end && t === 'head') || (end && !/^(head|body|html|br)$/.test(t))) return true;
        this.pop();
        this.phase = 'afterHead';
        if (t === 'head' && end) return true;
      }
      if (this.phase === 'afterHead' && !this.templates.length) {
        if (!end && headTags.has(t) && this.head) {
          this.stack.push(this.head);
          this.body(t, false, attrs);
          this.stack.splice(this.stack.indexOf(this.head), 1);
          return true;
        }
        if (t === 'head' || (end && !/^(body|html|br)$/.test(t))) return true;
        if (!end && t === 'frameset') {
          this.push(t, attrs);
          this.phase = 'frameset';
          return true;
        }
        this.phase = 'body';
        this.push('body', t === 'body' && !end ? attrs : empty);
        if (t === 'body' && !end) {
          this.frames = false;
          return true;
        }
      }
      if (this.phase === 'afterBody' || this.phase === 'afterHtml') {
        if (t === 'html' && end) {
          this.phase = 'afterHtml';
          return true;
        }
        this.phase = 'body';
      }
      return false;
    }
    characters(s: string) {
      const e = this.current;
      if (e[N] && e[N] !== HTML && !point(e) && !(e[N] === MATH && mathText.has(e[T]))) {
        this.text(clean(s));
        return;
      }
      if (s.includes('\0')) s = s.replaceAll('\0', '');
      if (!s) return;
      if (this.phase !== 'body' && !this.templates.length) {
        if (this.phase === 'frameset' || this.phase === 'afterFrameset') {
          this.text(s.replace(/[^\t\n\f\r ]/g, ''));
          return;
        }
        const lead = s.match(/^[\t\n\f\r ]+/)?.[0];
        if (lead) {
          if (this.phase !== 'beforeHtml' && this.phase !== 'beforeHead') this.text(lead);
          s = s.slice(lead.length);
          if (!s) return;
        }
        this.prepare('#text', false);
      }
      if (this.mode === 'select') {
        this.text(s);
        return;
      }
      if (this.mode === 'colgroup') {
        const lead = s.match(/^[\t\n\f\r ]+/)?.[0];
        if (lead) {
          this.text(lead);
          s = s.slice(lead.length);
        }
        if (!s || this.top[T] !== 'colgroup') return;
        this.pop();
        this.mode = 'table';
      }
      const visible = /[^\t\n\f\r ]/.test(s);
      if (visible) this.frames = false;
      if (this.mode && fosterTags.has(this.mode)) {
        if (!visible && fosterTags.has(this.top[T])) {
          this.text(s);
          return;
        }
        this.foster = true;
      }
      if (this.active.length && this.active[this.active.length - 1] !== this.top) this.reconstruct();
      this.text(s);
      this.foster = false;
    }
    tag(t: string, end: boolean, attrs: Attr[], self: boolean) {
      const e = this.current;
      if (
        e[N] &&
        e[N] !== HTML &&
        (end ||
          !(
            point(e) ||
            (e[N] === MATH && ((mathText.has(e[T]) && t !== 'mglyph' && t !== 'malignmark') || (e[T] === 'annotation-xml' && t === 'svg')))
          ))
      ) {
        if (end ? t === 'br' || t === 'p' : breakout.has(t) || (t === 'font' && attrs.some((a) => /^(color|face|size)$/.test(a.name)))) {
          while (this.stack.length > 1 && this.top[N] !== HTML && !point(this.top) && !(this.top[N] === MATH && mathText.has(this.top[T])))
            this.pop();
        } else if (!end) {
          this.push(e[N] === SVG ? svgTags.get(t) || t : t, attrs, e[N], self);
          return;
        } else {
          let i = this.stack.length - 1;
          for (; i > 0; i--) {
            const n = this.stack[i];
            if (n[N] === HTML) break;
            if (n[T].toLowerCase() === t) {
              this.through(i);
              return;
            }
          }
          if (!i) return;
        }
      }
      if (this.phase !== 'body' && this.prepare(t, end, attrs)) return;
      if (this.phase === 'frameset' || this.phase === 'afterFrameset') {
        if (t === 'noframes' && !end) this.push(t, attrs);
        else if (this.phase === 'frameset') {
          if (!end && (t === 'frame' || t === 'frameset')) this.push(t, attrs);
          if (end && t === 'frameset' && this.top[T] === 'frameset') {
            this.pop();
            if (this.top[T] !== 'frameset') this.phase = 'afterFrameset';
          }
        }
        return;
      }
      if (t === 'template') {
        if (!end) {
          this.push(t, attrs);
          this.active.push(null);
          this.templates.push('template');
          this.mode = 'template';
          this.frames = false;
        } else {
          for (let i = this.stack.length - 1; i > 0; i--)
            if (this.stack[i][T] === 'template' && this.stack[i][N] === HTML) {
              this.through(i);
              this.clearMarker();
              this.templates.pop();
              this.reset();
              break;
            }
        }
        return;
      }
      if (this.mode === 'template') {
        if (end) return;
        if (!headTags.has(t)) {
          this.mode = t === 'col' ? 'colgroup' : t === 'tr' ? 'tbody' : t === 'td' || t === 'th' ? 'tr' : tableParts.has(t) ? 'table' : '';
          this.templates[this.templates.length - 1] = this.mode;
        }
      }
      if (this.mode === 'select') {
        if (t === 'option' || t === 'optgroup' || (t === 'hr' && !end)) {
          if (this.top[T] === 'option' && (!end || t === 'option' || this.stack.at(-2)[T] === 'optgroup')) this.pop();
          if (t !== 'option' && this.top[T] === 'optgroup') this.pop();
          if (!end) this.push(t, attrs);
          return;
        }
        if (
          t === 'select' ||
          (!end && /^(input|keygen|textarea)$/.test(t)) ||
          ((t === 'table' || t === 'caption' || t === 'tr' || t === 'td' || t === 'th' || groups.has(t)) &&
            this.stack.some((n) => n[T] === 'table') &&
            (!end || this.scope(t, 'table') >= 0))
        ) {
          if (!this.closeTag('select')) return;
          this.reset();
          if (t === 'select') return;
        } else if (t !== 'html' && t !== 'script') return;
      }
      if (this.mode && this.table(t, end, attrs)) return;
      this.body(t, end, attrs, self);
      this.foster = false;
    }
    clearMarker() {
      while (this.active.length && this.active.pop()) {}
    }
    // Reprocess the token after closing an implied cell, row or section. A
    // fragment context can select a mode without providing a node to pop.
    table(t: string, end: boolean, attrs: Attr[]): boolean {
      for (;;) {
        const m = this.mode;
        if (!m) return false;
        if (m === 'caption' || m === 'td' || m === 'th') {
          if (end && (t === 'td' || t === 'th' || t === 'caption')) {
            if (t === m && this.closeTag(t, 'table')) {
              this.clearMarker();
              this.mode = m === 'caption' ? 'table' : 'tr';
            }
            return true;
          }
          if ((!end && tableParts.has(t)) || (end && (t === 'table' || (m !== 'caption' && (groups.has(t) || t === 'tr'))))) {
            if ((end && this.scope(t, 'table') < 0) || !this.closeTag(m, 'table')) return true;
            this.clearMarker();
            this.mode = m === 'caption' ? 'table' : 'tr';
            continue;
          }
          if (end && /^(body|html|col|colgroup)$/.test(t)) return true;
          return false;
        }
        if (m === 'colgroup') {
          if (!end && t === 'col') {
            this.push(t, attrs);
            return true;
          }
          if (!end && t === 'html') return false;
          if ((end && t === 'col') || this.top[T] !== 'colgroup') return true;
          this.pop();
          this.mode = 'table';
          if (end && t === 'colgroup') return true;
          continue;
        }
        if (m === 'tr') {
          if (!end && (t === 'td' || t === 'th')) {
            this.clearTo('tr');
            this.push(t, attrs);
            this.active.push(null);
            this.mode = t;
            return true;
          }
          if ((!end && tableParts.has(t)) || (end && (t === 'tr' || t === 'table' || groups.has(t)))) {
            if ((end && groups.has(t) && this.scope(t, 'table') < 0) || !this.closeTag('tr', 'table')) return true;
            this.reset();
            if (end && t === 'tr') return true;
            continue;
          }
        }
        if (groups.has(m)) {
          if (!end && (t === 'tr' || t === 'td' || t === 'th')) {
            this.clearTo(m);
            this.push('tr', t === 'tr' ? attrs : empty);
            this.mode = 'tr';
            if (t === 'tr') return true;
            continue;
          }
          if ((!end && tableParts.has(t)) || (end && (groups.has(t) || t === 'table'))) {
            if ((end && t !== 'table' && t !== m) || !this.closeTag(m, 'table')) return true;
            this.mode = 'table';
            if (end && t === m) return true;
            continue;
          }
        }
        if (!end && tableParts.has(t)) {
          this.clearTo('table');
          if (t === 'caption') this.active.push(null);
          const next = t === 'col' ? 'colgroup' : t === 'tr' || t === 'td' || t === 'th' ? 'tbody' : t;
          this.push(next, next === t ? attrs : empty);
          this.mode = next;
          if (next === t) return true;
          continue;
        }
        if (t === 'table') {
          if (!this.closeTag('table', 'table')) return true;
          this.reset();
          if (end) return true;
          continue;
        }
        if (end && (tableParts.has(t) || t === 'body' || t === 'html')) return true;
        if (!end && t === 'form') {
          if (!this.form && !this.templates.length) {
            this.form = this.push(t, attrs);
            this.pop();
          }
          return true;
        }
        if (!end && (t === 'script' || t === 'style' || (t === 'input' && attrs.some((a) => a.name === 'type' && a.v.toLowerCase() === 'hidden'))))
          return false;
        this.foster = true;
        return false;
      }
    }
    clearTo(t: string) {
      while (this.stack.length > 1 && this.top[T] !== t && this.top[T] !== 'template') this.pop();
    }
    body(t: string, end: boolean, attrs: Attr[], self = false) {
      if (end) {
        if (t === 'body' || t === 'html') {
          if (this.scope('body') >= 0) this.phase = t === 'body' ? 'afterBody' : 'afterHtml';
          return;
        }
        if (t === 'p') {
          if (!this.closeTag('p', 'button')) {
            this.push('p');
            this.pop();
          }
          return;
        }
        if (t === 'li' || t === 'dt' || t === 'dd') {
          this.closeTag(t, t === 'li' ? 'list' : '');
          return;
        }
        if (t === 'form' && !this.templates.length) {
          const f = this.form;
          this.form = null;
          if (f && this.scope('form') >= 0) {
            while (/^(dd|dt|li|optgroup|option|p|rb|rp|rt|rtc)$/.test(this.top[T])) this.pop();
            this.stack.splice(this.stack.indexOf(f), 1);
            this.hooks?.popped?.(f);
          }
          return;
        }
        if (blocks.has(t) || t === 'button' || t === 'pre' || t === 'listing' || t === 'form') {
          this.closeTag(t);
          return;
        }
        if (headings.has(t)) {
          for (let i = this.stack.length - 1; i > 0; i--) {
            const k = this.stack[i][T];
            if (headings.has(k)) {
              this.through(i);
              break;
            }
            if (boundaries.has(k)) break;
          }
          return;
        }
        if (objects.has(t)) {
          if (this.closeTag(t)) this.clearMarker();
          return;
        }
        if (formatting.has(t)) {
          this.adopt(t);
          return;
        }
        if (t !== 'br') {
          this.genericEnd(t);
          return;
        }
      }
      if (t === 'html' || t === 'body') {
        const target = this.stack[t === 'html' ? 1 : 2];
        if (!this.templates.length && target?.[T] === t) {
          attributes(target, attrs, true);
          if (t === 'body') this.frames = false;
        }
        return;
      }
      if (t === 'head' || t === 'frame' || tableParts.has(t)) return;
      if (t === 'frameset') {
        if (this.frames && this.stack[2]?.[T] === 'body') {
          K.take(this.stack[2]);
          this.through(2);
          this.push(t, attrs);
          this.phase = 'frameset';
        }
        return;
      }
      if (headTags.has(t)) {
        this.push(t, attrs);
        return;
      }
      if (t === 'form' && this.form && !this.templates.length) return;
      if (t === 'li' || t === 'dd' || t === 'dt') {
        this.frames = false;
        for (let i = this.stack.length - 1; i > 0; i--) {
          const e = this.stack[i],
            k = e[T];
          if (k === t || (t !== 'li' && (k === 'dd' || k === 'dt'))) {
            this.through(i);
            break;
          }
          if (isSpecial(e) && k !== 'address' && k !== 'div' && k !== 'p') break;
        }
      }
      if (
        blocks.has(t) ||
        headings.has(t) ||
        /^(li|dd|dt|pre|listing|form|plaintext|hr|xmp)$/.test(t) ||
        (t === 'table' && !stateOf(this.doc).quirks)
      )
        this.closeTag('p', 'button');
      if (headings.has(t) && headings.has(this.top[T])) this.pop();
      if (t === 'image') t = 'img';
      if (t === 'button') this.closeTag('button');
      if (t === 'option' || t === 'optgroup') {
        if (this.top[T] === 'option') this.pop();
      }
      if (t === 'a') {
        const ix = this.activeIndex(t);
        if (ix >= 0) {
          const old = this.active[ix];
          this.adopt(t);
          const i = this.active.indexOf(old);
          if (i >= 0) this.active.splice(i, 1);
          const j = this.stack.indexOf(old);
          if (j >= 0) this.stack.splice(j, 1);
        }
      }
      if (
        this.active.length &&
        !blocks.has(t) &&
        !headings.has(t) &&
        !/^(li|dd|dt|pre|listing|form|plaintext|hr|table|textarea|iframe|noembed|noscript|param|source|track|rb|rtc|rt|rp)$/.test(t)
      )
        this.reconstruct();
      if (t === 'nobr' && this.scope(t) >= 0) {
        this.adopt(t);
        this.reconstruct();
      }
      if (/^(rb|rtc|rt|rp)$/.test(t) && this.scope('ruby') >= 0) {
        while (/^(rb|rtc|rt|rp)$/.test(this.top[T]) && !(this.top[T] === 'rtc' && (t === 'rt' || t === 'rp'))) this.pop();
      }
      if (t === 'svg' || t === 'math') {
        this.push(t, attrs, t === 'svg' ? SVG : MATH, self);
        return;
      }
      const el = this.push(t, attrs);
      if (t === 'form' && !this.templates.length) this.form = el;
      if (t === 'select' || t === 'table') this.mode = t;
      if (objects.has(t)) this.active.push(null);
      if (formatting.has(t)) {
        let count = 0;
        for (let i = this.active.length - 1; i >= 0 && this.active[i]; i--) {
          const prev = this.active[i];
          if (prev[T] === t && prev[A].length === attrs.length && attrs.every((a) => attrOf(prev, a.name) === a.v) && ++count === 3) {
            this.active.splice(i, 1);
            break;
          }
        }
        this.active.push(el);
      }
      if (
        /^(area|br|button|embed|hr|iframe|img|keygen|listing|object|applet|marquee|pre|select|table|textarea|wbr|xmp)$/.test(t) ||
        (t === 'input' && attrOf(el, 'type')?.toLowerCase() !== 'hidden')
      )
        this.frames = false;
    }
    genericEnd(t: string) {
      for (let i = this.stack.length - 1; i > 0; i--) {
        const n = this.stack[i];
        if (n[T] === t && n[N] === HTML) {
          this.through(i);
          return;
        }
        if (isSpecial(n)) return;
      }
    }
    activeIndex(t: string) {
      for (let i = this.active.length - 1; i >= 0 && this.active[i]; i--) if (this.active[i][T] === t) return i;
      return -1;
    }
    reconstruct() {
      let i = this.active.length;
      while (i && this.active[i - 1] && !this.stack.includes(this.active[i - 1])) i--;
      for (; i < this.active.length; i++) {
        const el = K.clone(this.active[i], false, this.doc);
        this.place(el);
        this.stack.push(el);
        this.active[i] = el;
      }
    }
    // Adoption agency: split a formatting element across the first intervening
    // special block. The bookmark survives removal of intermediate entries.
    adopt(t: string) {
      const st = this.stack,
        list = this.active;
      if (this.top[T] === t && !list.includes(this.top)) {
        this.pop();
        return;
      }
      for (let pass = 0; pass < 8; pass++) {
        const index = this.activeIndex(t);
        if (index < 0) {
          this.genericEnd(t);
          return;
        }
        const fmt = list[index],
          at = st.indexOf(fmt);
        if (at < 0) {
          list.splice(index, 1);
          return;
        }
        if (this.scope(t) < 0) return;
        let b = at + 1;
        while (b < st.length && !isSpecial(st[b])) b++;
        if (b === st.length) {
          this.through(at);
          list.splice(index, 1);
          return;
        }
        const block = st[b],
          ancestor = st[at - 1];
        let last = block,
          bookmark = index;
        for (let j = b - 1; j > at; j--) {
          const n = st[j];
          let k = list.indexOf(n);
          if (b - j > 3 && k >= 0) {
            list.splice(k, 1);
            if (k < bookmark) bookmark--;
            k = -1;
          }
          if (k < 0) {
            st.splice(j, 1);
            continue;
          }
          const copy = K.clone(n, false, this.doc);
          st[j] = list[k] = copy;
          if (last === block) bookmark = k + 1;
          if (last[P]) K.take(last);
          append(copy, last);
          last = copy;
        }
        if (last[P]) K.take(last);
        const before = this.foster;
        this.foster = fosterTags.has(ancestor[T]);
        this.place(last, ancestor);
        this.foster = before;
        const copy = K.clone(fmt, false, this.doc);
        while (block[F]) {
          const n = block[F];
          K.take(n);
          append(copy, n);
        }
        append(block, copy);
        list.splice(index, 1);
        list.splice(bookmark > index ? bookmark - 1 : bookmark, 0, copy);
        st.splice(at, 1);
        st.splice(st.indexOf(block) + 1, 0, copy);
      }
    }
  }
  K.parser = (doc: any, html: string, hooks: any) => new Parser(doc, html, hooks);
  K.parseInto = (doc: any, html: string, allowShadow = true) => {
    const p = new Parser(doc, html, null);
    p.allowShadow = allowShadow;
    p.run();
  };
  K.fragment = (html: string, context: any, allowShadow = false) => {
    const p = new Parser(context[S.doc], html, null, context);
    p.allowShadow = allowShadow;
    p.run();
    if (K.upgradeTree) stateOf(p.stack[0]).parsedFragment = true;
    return p.stack[0];
  };
  const escape = (s: string, attr: boolean, xml: boolean) => {
    s = s.replaceAll('&', '&amp;');
    if (!xml) s = s.replaceAll('\xa0', '&nbsp;');
    if (attr) s = s.replaceAll('"', '&quot;');
    if (xml || !attr) s = s.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    if (xml && attr) s = s.replaceAll('\t', '&#x9;').replaceAll('\n', '&#xA;').replaceAll('\r', '&#xD;');
    return s;
  };
  const qualified = (e: any) => (e[S.pre] ? e[S.pre] + ':' + e[T] : e[T]);
  // Iterative traversal so deeply nested markup does not consume the JS call stack.
  function shadowMarkup(el: any, options: any): string {
    const root = el[S.shadow];
    if (!root) return '';
    const st = root[S.state];
    if (!(options.serializableShadowRoots && st.serializable) && !options.shadowRoots?.includes(root)) return '';
    let tag = '<template shadowrootmode="' + st.mode + '"';
    if (st.delegatesFocus) tag += ' shadowrootdelegatesfocus=""';
    if (st.serializable) tag += ' shadowrootserializable=""';
    if (st.slotAssignment === 'manual') tag += ' shadowrootslotassignment="manual"';
    if (st.clonable) tag += ' shadowrootclonable=""';
    return tag + '>' + serialize(root, false, false, options) + '</template>';
  }
  function serialize(root: any, outer: boolean, xml: boolean, options?: any) {
    let out = options && !outer ? shadowMarkup(root, options) : '';
    const stack: any[] = [];
    const namespaces: Record<string, string>[] = [];
    let n = outer ? root : K.contentOf(root)[F];
    while (n) {
      let child: any;
      if (n.nodeType === 1) {
        const name = qualified(n);
        out += '<' + name;
        child = K.contentOf(n)[F];
        if (xml) {
          const scope = Object.create(namespaces.at(-1) || null);
          for (const a of n[A]) if (a.ns === XMLNS) scope[a.name.slice(6)] = a.v;
          const declare = (prefix: string, uri: string) => {
            if ((scope[prefix] || '') === uri || prefix === 'xml' || prefix === 'xmlns') return;
            scope[prefix] = uri;
            out += ' xmlns' + (prefix ? ':' + prefix : '') + '="' + escape(uri, true, true) + '"';
          };
          declare(n[S.pre] || '', n[N] || '');
          for (const a of n[A]) if (a.pre && a.ns) declare(a.pre, a.ns);
          if (child) namespaces.push(scope);
        }
        for (const a of n[A]) out += ' ' + a.name + '="' + escape(a.v, true, xml) + '"';
        if (xml && !child) out += '/>';
        else {
          out += '>';
          if (options && n[S.shadow]) out += shadowMarkup(n, options);
          if (!xml && n[N] === HTML && voids.has(n[T])) child = null;
          else if (!child) out += '</' + name + '>';
        }
      } else if (n.nodeType === 3) {
        out += !xml && n[P]?.[N] === HTML && raw.has(n[P][T]) ? n[D] : escape(n[D], false, xml);
      } else if (n.nodeType === 8) out += '<!--' + n[D] + '-->';
      else if (n.nodeType === 10)
        out +=
          '<!DOCTYPE ' +
          n.name +
          (xml ? (n.publicId ? ' PUBLIC "' + n.publicId + '"' : n.systemId ? ' SYSTEM' : '') + (n.systemId ? ' "' + n.systemId + '"' : '') : '') +
          '>';
      else if (n.nodeType === 4) out += '<![CDATA[' + n[D] + ']]>';
      else if (n.nodeType === 7) out += '<?' + n.target + ' ' + n[D] + (xml ? '?>' : '>');
      else child = n[F];
      if (child) {
        stack.push(n);
        n = child;
        continue;
      }
      while (!n[X] && stack.length) {
        n = stack.pop();
        if (n.nodeType === 1) {
          if (xml) namespaces.pop();
          out += '</' + qualified(n) + '>';
        }
      }
      if (outer && n === root) break;
      n = n[X];
    }
    return out;
  }
  K.serialize = (n: any, options?: any) => serialize(n, false, false, options);
  K.serializeNode = (n: any) => serialize(n, true, false);
  K.toXml = (n: any) => serialize(n, true, true);

  // Small, non-validating XML reader. No DTD expansion or external resources.
  K.parseXml = (source: string, type: string) => {
    const doc = K.newDocument(undefined, true);
    stateOf(doc).type = type;
    const s = normal(source),
      stack: any[] = [doc],
      scopes: any[] = [Object.assign(Object.create(null), { xml: XML, xmlns: XMLNS })];
    const fail = () => {
      const d = K.newDocument(undefined, true);
      stateOf(d).type = type;
      const error = K.create(d, 'parsererror', 'http://www.mozilla.org/newlayout/xml/parsererror.xml', null, true);
      append(d, error);
      append(error, d.createTextNode('Malformed XML'));
      return d;
    };
    let invalid = false,
      root = false;
    const unescape = (v: string) =>
      v.replace(/&(?:#(?:x[\da-fA-F]+|\d+);|amp;|apos;|quot;|lt;|gt;)?/g, (ref) => {
        if (ref[1] === '#') {
          const code = Number(ref.slice(2, -1).replace(/^x/, '0x'));
          if ((code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) || code === 9 || code === 10 || code === 13)
            return String.fromCodePoint(code);
        } else if (ref.length > 1) return decode(ref);
        invalid = true;
        return '';
      });
    const name = /[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?/uy;
    const attr = /\s+([\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?)\s*=\s*("[^"<]*"|'[^'<]*')/uy;
    let i = 0;
    while (i < s.length) {
      const parent = stack.at(-1);
      if (s[i] !== '<') {
        let j = s.indexOf('<', i);
        if (j < 0) j = s.length;
        const text = s.slice(i, j);
        if (parent === doc) {
          if (text.trim()) return fail();
        } else append(parent, doc.createTextNode(unescape(text)));
        i = j;
        continue;
      }
      if (s.startsWith('<!--', i) || s.startsWith('<![CDATA[', i) || s.startsWith('<?', i)) {
        const pi = s[i + 1] === '?',
          comment = s[i + 2] === '-';
        const j = s.indexOf(pi ? '?>' : comment ? '-->' : ']]>', i + (pi ? 2 : comment ? 4 : 9));
        if (j < 0) return fail();
        const data = s.slice(i + (pi ? 2 : comment ? 4 : 9), j);
        if (pi) {
          const target = data.split(/\s/, 1)[0];
          if (target !== 'xml') append(parent, doc.createProcessingInstruction(target, data.slice(target.length).trimStart()));
        } else if (comment) {
          if (data.includes('--')) return fail();
          append(parent, doc.createComment(data));
        } else if (parent === doc) return fail();
        else append(parent, doc.createCDATASection(data));
        i = j + (pi ? 2 : 3);
        continue;
      }
      if (s.startsWith('<!DOCTYPE', i)) {
        const j = s.indexOf('>', i);
        if (j < 0 || root || doc.doctype) return fail();
        const d = new win.DocumentType(K.TOKEN, doc);
        d.name = s
          .slice(i + 9, j)
          .trim()
          .split(/\s/)[0];
        append(doc, d);
        i = j + 1;
        continue;
      }
      if (s.startsWith('</', i)) {
        const j = s.indexOf('>', i);
        if (j < 0 || parent === doc || qualified(parent) !== s.slice(i + 2, j).trimEnd()) return fail();
        stack.pop();
        scopes.pop();
        i = j + 1;
        continue;
      }
      name.lastIndex = i + 1;
      const m = name.exec(s);
      if (!m) return fail();
      i = name.lastIndex;
      const ns = Object.create(scopes.at(-1)),
        attrs: Attr[] = [];
      for (;;) {
        attr.lastIndex = i;
        const a = attr.exec(s);
        if (!a) break;
        i = attr.lastIndex;
        const k = a[1],
          v = unescape(a[2].slice(1, -1).replace(/[\t\n]/g, ' '));
        if (attrs.some((x) => x.name === k)) return fail();
        if (k === 'xmlns' || k.startsWith('xmlns:')) ns[k.slice(6)] = v;
        attrs.push(record(k, v));
      }
      while (space(s.charCodeAt(i))) i++;
      const self = s[i] === '/';
      if (self) i++;
      if (s[i++] !== '>' || (parent === doc && root)) return fail();
      root = true;
      const q = m[0],
        split = q.indexOf(':'),
        pre = split < 0 ? '' : q.slice(0, split);
      if (pre && !ns[pre]) return fail();
      const el = K.create(doc, q.slice(split + 1), ns[pre] || null, pre || null, true);
      for (const a of attrs) {
        if (a.name === 'xmlns') a.ns = XMLNS;
        else if (a.name.includes(':')) {
          [a.pre, a.local] = a.name.split(':');
          if (!ns[a.pre]) return fail();
          a.ns = ns[a.pre];
        }
        el[A].push(a);
      }
      append(parent, el);
      if (!self) {
        stack.push(el);
        scopes.push(ns);
      }
    }
    return !root || invalid || stack.length !== 1 ? fail() : doc;
  };
}
