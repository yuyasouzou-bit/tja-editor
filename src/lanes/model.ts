/**
 * レーンエディタの「位置」の計算。
 *
 * 譜面上の位置は (小節, 小節の中の割合) で表す。割合は分数（Frac）なので、
 * 12分・24分・192分などが混ざっても誤差なく扱える。
 * 時刻への変換は timing.ts の結果（ノーツ行ごとの時刻）だけを使う（プレビュー・テキストと同じ計算）。
 */
import { frac, fracAdd, fracCmp, fracDiv, fracKey, fracMul, fracSub, toFrac, ZERO, type Frac } from '../core/frac';
import type { LineSpan, TimedChart, TimedEvent, TimedMeasure, TimedNote } from '../core/timing';

/** 譜面上の位置。tm = 譜面ブロック内の小節（書かれた順の番号） */
export interface Pos {
  tm: number;
  pos: Frac;
}

export interface LMeasure {
  tm: number;
  /** 表示用の小節番号（1始まり） */
  no: number;
  start: number;
  end: number;
  sigNum: number;
  sigDen: number;
  divs: number;
  spans: LineSpan[];
  /** 小節の長さ（全音符いくつ分か） */
  len: Frac;
  /** 譜面の頭からの長さ（全音符いくつ分か） */
  whole: Frac;
  /** 表示順（this.measures での番号） */
  order: number;
}

export const posKey = (p: Pos) => `${p.tm}:${fracKey(p.pos)}`;
export const notePos = (n: { textMeasure: number; div: number; divs: number }): Pos => ({
  tm: n.textMeasure,
  pos: n.divs > 0 ? frac(n.div, n.divs) : ZERO,
});

export class LaneModel {
  readonly measures: LMeasure[] = [];
  readonly byTm = new Map<number, LMeasure>();
  /** 時刻順のノーツ（この分岐だけ） */
  readonly notes: TimedNote[];
  /** notes の元の番号（TimedChart.notes での位置） */
  readonly noteIdx: number[];
  readonly events: TimedEvent[];
  private _byKey: Map<string, number> | null = null;

  /** posKey → notes の番号（必要になったときに作る） */
  get byKey(): Map<string, number> {
    if (!this._byKey) {
      const m = new Map<string, number>();
      this.notes.forEach((n, i) => m.set(posKey(notePos(n)), i));
      this._byKey = m;
    }
    return this._byKey;
  }

  constructor(
    readonly t: TimedChart,
    readonly branch: number,
  ) {
    const mask = 1 << branch;
    let whole = ZERO;
    const tms: TimedMeasure[] = t.measures.filter((m) => m.branches & mask);
    const spansByTm = new Map<number, LineSpan[]>();
    for (const s of t.spans) {
      if (!(s.branches & mask)) continue;
      let a = spansByTm.get(s.textMeasure);
      if (!a) spansByTm.set(s.textMeasure, (a = []));
      a.push(s);
    }
    for (const m of tms) {
      const len = toFrac((m.sigNum > 0 ? m.sigNum : 4) / (m.sigDen > 0 ? m.sigDen : 4), 9600);
      const lm: LMeasure = {
        tm: m.textMeasure,
        no: m.measureNo,
        start: m.startTime,
        end: m.endTime,
        sigNum: m.sigNum,
        sigDen: m.sigDen,
        divs: m.divs,
        spans: (spansByTm.get(m.textMeasure) ?? []).sort((a, b) => a.divStart - b.divStart),
        len,
        whole,
        order: this.measures.length,
      };
      whole = fracAdd(whole, len);
      this.measures.push(lm);
      this.byTm.set(lm.tm, lm);
    }
    const idx: number[] = [];
    t.notes.forEach((n, i) => {
      if (n.branches & mask) idx.push(i);
    });
    // ふつうは書かれた順＝時刻順なので、並べ替えが要るときだけ並べ替える
    let sorted = true;
    for (let k = 1; k < idx.length; k++) {
      if (t.notes[idx[k]].time < t.notes[idx[k - 1]].time) {
        sorted = false;
        break;
      }
    }
    if (!sorted) idx.sort((a, b) => t.notes[a].time - t.notes[b].time || a - b);
    this.noteIdx = idx;
    this.notes = idx.map((i) => t.notes[i]);
    this.events = t.events.filter((e) => e.branches & mask).sort((a, b) => a.time - b.time);
  }

  /** 位置の時刻(ms) */
  timeAt(p: Pos): number {
    const m = this.byTm.get(p.tm);
    if (!m) return 0;
    const f = p.pos.n / p.pos.d;
    if (m.divs === 0 || m.spans.length === 0) return m.start + f * (m.end - m.start);
    const x = f * m.divs;
    let s = m.spans[0];
    for (const sp of m.spans) if (sp.divStart <= x + 1e-9) s = sp;
    return s.time0 + s.dt * (x - s.divStart);
  }

  /** 時刻を含む小節と、その中の割合（0〜1、小数） */
  locate(time: number): { m: LMeasure; f: number } | null {
    const ms = this.measures;
    if (ms.length === 0) return null;
    let lo = 0;
    let hi = ms.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ms[mid].start <= time + 1e-6) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const m = ms[ans];
    if (m.divs === 0 || m.spans.length === 0) {
      const len = m.end - m.start;
      return { m, f: len > 0 ? Math.max(0, Math.min(1, (time - m.start) / len)) : 0 };
    }
    let s = m.spans[0];
    for (const sp of m.spans) if (sp.time0 <= time + 1e-6) s = sp;
    const x = s.dt > 0 ? (time - s.time0) / s.dt : 0;
    const xc = s.divStart + Math.max(0, Math.min(s.count, x));
    return { m, f: Math.max(0, Math.min(1, xc / m.divs)) };
  }

  /** グリッドの1目盛り（小節の中の割合） */
  gridStep(m: LMeasure, grid: number): Frac {
    return frac(m.len.d, grid * m.len.n);
  }

  /** 小節の中のグリッドの数 */
  gridCount(m: LMeasure, grid: number): number {
    return Math.ceil((grid * m.len.n) / m.len.d - 1e-9);
  }

  /** 時刻にいちばん近いグリッドの位置 */
  snap(time: number, grid: number): Pos | null {
    const l = this.locate(time);
    if (!l) return null;
    const { m, f } = l;
    const step = this.gridStep(m, grid);
    let k = Math.round(f / (step.n / step.d));
    // 時刻で比べてより近いほうへ（BPMが途中で変わる小節のため）
    const cands = [k - 1, k, k + 1].filter((x) => x >= 0);
    let best = k;
    let bestD = Infinity;
    for (const c of cands) {
      const p = this.gridPos(m, step, c);
      if (!p) continue;
      const d = Math.abs(this.timeAt(p) - time);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    k = best;
    return this.gridPos(m, step, k) ?? { tm: m.tm, pos: ZERO };
  }

  private gridPos(m: LMeasure, step: Frac, k: number): Pos | null {
    const pos = frac(k * step.n, step.d);
    if (fracCmp(pos, { n: 1, d: 1 }) < 0) return { tm: m.tm, pos };
    const next = this.measures[m.order + 1];
    if (next && fracCmp(pos, { n: 1, d: 1 }) === 0) return { tm: next.tm, pos: ZERO };
    return null;
  }

  /** グリッドで1つ進める・戻す */
  step(p: Pos, grid: number, dir: 1 | -1): Pos {
    const m = this.byTm.get(p.tm);
    if (!m) return p;
    const step = this.gridStep(m, grid);
    const q = fracDiv(p.pos, step); // 何目盛り目か（小数もありうる）
    const k = dir > 0 ? Math.floor(q.n / q.d) + 1 : Math.ceil(q.n / q.d) - 1;
    if (k < 0) {
      const prev = this.measures[m.order - 1];
      if (!prev) return { tm: m.tm, pos: ZERO };
      const ps = this.gridStep(prev, grid);
      return { tm: prev.tm, pos: frac((this.gridCount(prev, grid) - 1) * ps.n, ps.d) };
    }
    const pos = frac(k * step.n, step.d);
    if (fracCmp(pos, { n: 1, d: 1 }) >= 0) {
      const next = this.measures[m.order + 1];
      return next ? { tm: next.tm, pos: ZERO } : p;
    }
    return { tm: m.tm, pos };
  }

  /** 小節単位で進める・戻す */
  stepMeasure(p: Pos, dir: 1 | -1): Pos {
    const m = this.byTm.get(p.tm);
    if (!m) return p;
    if (dir < 0 && p.pos.n > 0) return { tm: m.tm, pos: ZERO };
    const o = this.measures[m.order + dir];
    return o ? { tm: o.tm, pos: ZERO } : p;
  }

  /** 位置 → 譜面の頭からの長さ（全音符いくつ分） */
  wholeOf(p: Pos): Frac | null {
    const m = this.byTm.get(p.tm);
    if (!m) return null;
    return fracAdd(m.whole, fracMul(p.pos, m.len));
  }

  /** 譜面の頭からの長さ → 位置 */
  posOfWhole(w: Frac): Pos | null {
    const ms = this.measures;
    if (ms.length === 0 || w.n < 0) return null;
    let lo = 0;
    let hi = ms.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (fracCmp(ms[mid].whole, w) <= 0) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (ans < 0) return null;
    const m = ms[ans];
    const pos = fracDiv(fracSub(w, m.whole), m.len);
    if (fracCmp(pos, { n: 1, d: 1 }) >= 0) return null;
    return { tm: m.tm, pos };
  }

  /** 書かれた順で比べる */
  cmp(a: Pos, b: Pos): number {
    const ma = this.byTm.get(a.tm)?.order ?? a.tm;
    const mb = this.byTm.get(b.tm)?.order ?? b.tm;
    return ma - mb || fracCmp(a.pos, b.pos);
  }

  /** 時刻の範囲 [t0, t1] にあるノーツ（notes の番号の範囲） */
  noteRange(t0: number, t1: number): [number, number] {
    const a = this.lowerBound(t0);
    const b = this.lowerBound(t1 + 1e-6);
    return [a, b];
  }

  private lowerBound(time: number): number {
    const ns = this.notes;
    let lo = 0;
    let hi = ns.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ns[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private _beats: { time: number; strong: boolean }[] | null = null;

  /** メトロノームの拍（拍子の分母の音符ごと。小節の頭は strong） */
  get beats(): { time: number; strong: boolean }[] {
    if (this._beats) return this._beats;
    const out: { time: number; strong: boolean }[] = [];
    for (const m of this.measures) {
      const den = Number.isInteger(m.sigDen) && m.sigDen > 0 ? m.sigDen : 4;
      const step = this.gridStep(m, den);
      const count = this.gridCount(m, den);
      for (let k = 0; k < count; k++) out.push({ time: this.timeAt({ tm: m.tm, pos: frac(k * step.n, step.d) }), strong: k === 0 });
    }
    out.sort((a, b) => a.time - b.time);
    return (this._beats = out);
  }

  /** 位置にあるノーツ（notes の番号、なければ -1） */
  noteAt(p: Pos): number {
    return this.byKey.get(posKey(p)) ?? -1;
  }
}

const cache = new WeakMap<TimedChart, LaneModel[]>();
export function laneModel(t: TimedChart, branch: number): LaneModel {
  let arr = cache.get(t);
  if (!arr) cache.set(t, (arr = []));
  return (arr[branch] ??= new LaneModel(t, branch));
}
