const strip = (t: string) =>
  t
    .replace(/\[(chrome|ghost|wire|lightpanda)\]/g, '[tier]')
    .replace(/https?:\/\/127\.0\.0\.1:\d+/g, '{F}')
    .replace(/\d+(\.\d+)? ?(ms|s)\b/g, 'N ms')
    .replace(/([\]}])\d+/g, '$1');

export function similarity(a: string, b: string): number {
  const A = new Set(strip(a).split('\n').map((x) => x.trim()).filter(Boolean));
  const B = new Set(strip(b).split('\n').map((x) => x.trim()).filter(Boolean));
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

export function wordSimilarity(a: string, b: string): number {
  const words = (t: string) => new Set(strip(t).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
  const A = words(a);
  const B = words(b);
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
