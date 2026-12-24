// Two exact tests for paired results.

/** McNemar, two-sided and exact: `b` pairs went one way, `c` the other. */
export function mcnemar(b: number, c: number): number {
  const n = b + c;
  if (!n) return 1;
  let p = 0;
  let choose = 1;
  for (let k = 0; k <= Math.min(b, c); k++) {
    p += choose;
    choose = (choose * (n - k)) / (k + 1);
  }
  return Math.min(1, (2 * p) / 2 ** n);
}

export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** The median of paired differences with a 95% bootstrap interval (fixed seed). */
export function medianDiff(d: number[], rounds = 4000): { median: number; low: number; high: number } {
  let x = 7;
  const rnd = () => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) >>> 8) / 0x7fffff;
  const ms = Array.from({ length: rounds }, () => median(d.map(() => d[Math.min(d.length - 1, Math.floor(rnd() * d.length))]))).sort((a, b) => a - b);
  return { median: median(d), low: ms[Math.floor(rounds * 0.025)], high: ms[Math.floor(rounds * 0.975)] };
}
