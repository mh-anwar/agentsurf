// Browser-side js()/peek() for a caller-owned test page. Parse before execution:
// a script that acts and then throws a SyntaxError must never run a second time.
import { Script } from 'node:vm';

function parses(source: string): boolean {
  try {
    new Script(source);
    return true;
  } catch {
    return false;
  }
}

// Runs in the page. Keep the wire value in the same form as Chrome's evalJs.
async function scriptValue(result: unknown): Promise<string> {
  const resolved = await result;
  const value = typeof resolved === 'function' ? await resolved() : resolved;
  if (value instanceof Node) return (value instanceof Element ? value.outerHTML : String(value.textContent)).slice(0, 600);
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  if (Object.is(value, -0)) return '-0';
  if (typeof value === 'bigint') return value + 'n';
  const seen = new WeakSet();
  return JSON.stringify(value, (_, item) => {
    if (item && typeof item === 'object') {
      if (seen.has(item)) return '[circular]';
      seen.add(item);
    }
    if (typeof item === 'function') return '[function]';
    if (typeof item === 'bigint') return item + 'n';
    return item;
  }) ?? String(value);
}

export function fixtureScript(code: string): string {
  const expression = `(async () => (\n${code.replace(/;\s*$/, '')}\n))()`;
  // Statements have a completion value in the browser. An explicit return
  // or top-level await needs a function body instead.
  const run = parses(expression) ? expression : parses(code) ? `(0,eval)(${JSON.stringify(code)})` : `(async () => {\n${code}\n})()`;
  return `(${scriptValue.toString()})(${run})`;
}
