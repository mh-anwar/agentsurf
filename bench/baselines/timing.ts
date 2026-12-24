// Where a run's time went, from the timestamps claude puts on its stream-json messages.
//
// Tool time is the union of the tool_use -> tool_result spans (calls made in parallel are not counted
// twice). Model time is everything else in the run: the model, plus claude's own start-up.

export interface TimeSplit {
  toolMs: number;
  modelMs: number;
  /** each tool call's own span, in call order */
  callMs: number[];
}

/** Total length covered by a set of [start, end] spans. */
export function unionMs(spans: [number, number][]): number {
  let total = 0, from = 0, to = -Infinity;
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (s > to) {
      if (to > from) total += to - from;
      from = s;
      to = e;
    } else if (e > to) to = e;
  }
  if (to > from) total += to - from;
  return total;
}

/**
 * `totalMs` is the run's wall time. `endMs` is the clock time the run ended: a call with no result (a
 * timeout) lasts until then. Undefined when a tool call has no timestamp, so nothing is guessed.
 */
export function timeSplit(lines: string[], totalMs: number, endMs?: number): TimeSplit | undefined {
  const start = new Map<string, number>(); // insertion order = call order
  const end = new Map<string, number>();
  let last = 0;
  for (const line of lines) {
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if ((d.type !== 'assistant' && d.type !== 'user') || !Array.isArray(d.message?.content)) continue;
    const ts = Date.parse(d.timestamp);
    for (const b of d.message.content) {
      const id: string | undefined = d.type === 'assistant' && b.type === 'tool_use' ? b.id : d.type === 'user' && b.type === 'tool_result' ? b.tool_use_id : undefined;
      if (!id) continue;
      if (!Number.isFinite(ts)) return undefined;
      last = Math.max(last, ts);
      const side = d.type === 'assistant' ? start : end;
      if (!side.has(id)) side.set(id, ts);
    }
  }
  const spans = [...start].map(([id, s]): [number, number] => [s, Math.max(s, end.get(id) ?? endMs ?? last)]);
  const toolMs = Math.min(unionMs(spans), totalMs);
  return { toolMs, modelMs: totalMs - toolMs, callMs: spans.map(([s, e]) => e - s) };
}
