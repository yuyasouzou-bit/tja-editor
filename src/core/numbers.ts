/**
 * 数値の読み取り（OpenTaiko の ParseReal / ParseComplex に合わせる）。
 * 読めない値は NaN を返し、呼び出し側で「命令のエラー（無視される）」として扱う。
 */

export interface Complex {
  re: number;
  im: number;
}

const normalizeInf = (s: string) => s.replace(/inf(?:inity)?/gi, 'Infinity');

/** .NET の double.Parse 相当（前後の空白は可、それ以外の余計な文字があれば NaN） */
export function parseReal(input: string | undefined): number {
  if (input === undefined) return NaN;
  const s = normalizeInf(input).trim();
  if (!/^[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/.test(s)) return NaN;
  return Number(s);
}

/** #SCROLL の引数。'i' を含むときだけ複素数として読む（OpenTaiko と同じ） */
export function parseScrollArg(arg: string): Complex {
  if (arg.indexOf('i') !== -1) return parseComplex(arg);
  return { re: parseReal(arg), im: 0 };
}

/** 複素数 "a+bi" / "bi" / "a bi" / "i" などを読む */
export function parseComplex(input: string): Complex {
  const ri = [0, 0];
  // (?<=[^e\s])\s*(?=[+-]) | (?<=[^e\s])\s+(?=[^e\s])  （e は大文字小文字区別なし）
  const parts = input.split(/(?<=[^eE\s])\s*(?=[+-])|(?<=[^eE\s])\s+(?=[^eE\s])/);
  let idxRI = 0;
  if (parts[0].endsWith('i')) idxRI = 1;
  for (let i = 0, n = Math.min(2 - idxRI, parts.length); i < n; i++) {
    let part = normalizeInf(parts[i]).replace(/ /g, '');
    if (idxRI + i === 1 && part.endsWith('i')) {
      part = part.replace(/i+$/, '');
      if (part.length === 0 || part.endsWith('+') || part.endsWith('-')) part += '1';
    }
    const v = parseReal(part);
    if (Number.isNaN(v)) return { re: NaN, im: NaN };
    ri[idxRI + i] = v;
  }
  return { re: ri[0], im: ri[1] };
}

export const cAdd = (a: Complex, b: Complex): Complex => ({ re: a.re + b.re, im: a.im + b.im });
export const cSub = (a: Complex, b: Complex): Complex => ({ re: a.re - b.re, im: a.im - b.im });
export const cMul = (a: Complex, b: Complex): Complex => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
export const cScale = (a: Complex, k: number): Complex => ({ re: a.re * k, im: a.im * k });
export const cIsZero = (a: Complex) => a.re === 0 && a.im === 0;
export const cEq = (a: Complex, b: Complex) => a.re === b.re && a.im === b.im;

export function formatComplex(c: Complex): string {
  if (c.im === 0) return trimNum(c.re);
  const im = c.im === 1 ? '' : c.im === -1 ? '-' : trimNum(c.im);
  if (c.re === 0) return `${im}i`;
  return `${trimNum(c.re)}${c.im >= 0 ? '+' : ''}${im}i`;
}

/** 数値を短く表示（小数点以下の不要な0を消す） */
export function trimNum(v: number, digits = 6): string {
  if (!Number.isFinite(v)) return String(v);
  return parseFloat(v.toFixed(digits)).toString();
}
