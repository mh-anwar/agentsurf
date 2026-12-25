// A reporter for node --test: the files with a failed test, one per line (scripts/test.mjs).
export default async function* (events) {
  for await (const { type, data } of events) if (type === 'test:fail' && !data.todo) yield `${data.file ?? data.name}\n`;
}
