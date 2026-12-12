/**
 * 分数（小節の中の位置を、ずれなく表すため）。例: 小節の 3/16 の位置。
 */
export interface Frac {
  n: number;
  d: number;
}

export function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

export function lcm(a: number, b: number): number {
  if (a === 0) return b;
  if (b === 0) return a;
  return (Math.abs(a) / gcd(a, b)) * Math.abs(b);
}

export function frac(n: number, d: number): Frac {
  if (d === 0) throw new Error('分母が0です');
  if (d < 0) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

export const fracValue = (f: Frac) => f.n / f.d;
export const fracEq = (a: Frac, b: Frac) => a.n === b.n && a.d === b.d;
export const fracCmp = (a: Frac, b: Frac) => a.n * b.d - b.n * a.d;
export const fracKey = (f: Frac) => `${f.n}/${f.d}`;
export const fracAdd = (a: Frac, b: Frac) => frac(a.n * b.d + b.n * a.d, a.d * b.d);
export const fracSub = (a: Frac, b: Frac) => frac(a.n * b.d - b.n * a.d, a.d * b.d);
export const fracMul = (a: Frac, b: Frac) => frac(a.n * b.n, a.d * b.d);
export const fracDiv = (a: Frac, b: Frac) => frac(a.n * b.d, a.d * b.n);
export const ZERO: Frac = { n: 0, d: 1 };

/** 小数を、分母が maxDen 以下の近い分数にする（連分数） */
export function toFrac(x: number, maxDen = 3840, eps = 1e-7): Frac {
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let h1 = 1;
  let h0 = 0;
  let k1 = 0;
  let k0 = 1;
  let b = x;
  for (let i = 0; i < 64; i++) {
    const a = Math.floor(b);
    const h2 = a * h1 + h0;
    const k2 = a * k1 + k0;
    if (k2 > maxDen) break;
    h0 = h1;
    h1 = h2;
    k0 = k1;
    k1 = k2;
    if (Math.abs(x - h1 / k1) < eps) break;
    const r = b - a;
    if (r < 1e-12) break;
    b = 1 / r;
  }
  if (k1 === 0) return { n: 0, d: 1 };
  return frac(sign * h1, k1);
}
