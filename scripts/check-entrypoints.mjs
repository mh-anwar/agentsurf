// Check the static import closure of each public entry, including shared chunks.
// Dynamic imports are runtime decisions and must be exercised in smoke tests.
import assert from 'node:assert/strict';

export function checkEntrypoints({ outputs }) {
  function sources(entry) {
    const root = Object.keys(outputs).find(path => outputs[path].entryPoint === entry);
    assert.ok(root, 'Missing entry point for ' + entry);
    const files = new Set([root]);
    const inputs = new Set();
    for (const path of files) {
      const output = outputs[path];
      for (const source of Object.keys(output.inputs)) inputs.add(source);
      for (const child of output.imports) {
        if (child.kind === 'dynamic-import') continue;
        if (child.external) {
          assert.ok(child.path.startsWith('node:'), entry + ' eagerly imports ' + child.path);
        } else files.add(child.path);
      }
    }
    return inputs;
  }
  const builder = sources('src/native.ts');
  assert.ok(!builder.has('src/runtime.ts'), 'Importing steps must leave the runtime unloaded');
  for (const entry of ['src/native.ts', 'src/native-session.ts', 'src/cli.ts']) {
    for (const source of sources(entry)) {
      if (/^src\/engines\/(playwright\/|(?:chrome|lightpanda|ghost)\/engine\.ts)/.test(source)) {
        throw new Error(entry + ' eagerly imports ' + source);
      }
    }
  }
}
