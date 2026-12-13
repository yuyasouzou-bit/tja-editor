/**
 * 運手の分析（色の切り替わり）と、小節ごとの色の割合。
 *
 * 決めごと（docs/tja-spec-notes.md の「第4段階」にも書いてある）：
 * - 対象はコンボになるノーツのうち、ドン系（ドン・大ドン・手つなぎ大ドン）とカッ系（カッ・大カッ・手つなぎ大カッ）。
 *   紫ノーツ（G）はどちらの色でもないので、つながりを切る。連打・風船・爆弾・ADLIB は数えない（間に入っても切らない）。
 * - 「つながり」：となりのノーツとの間が、決めた音符（初期設定は16分）以下なら同じつながりとする。
 *   音符の長さは前のノーツの BPM で出す（全音符 = 240000 / BPM ms。拍子は関係しない）。#DELAY の止まる時間も間に入る。
 * - つながりの中のとなり合う2つを「ドド・ドカ・カド・カカ」に分けて数える。ドカ＝ドン→カッ、カド＝カッ→ドン。
 * - 同じ時刻に重なったノーツ（同時押しなど）は、間が 0 なので同じつながりに入る。
 */
import { isBigNote, isComboNote, isDonLike, isKaLike } from '../core/notes';
import type { TimedChart } from '../core/timing';

/** つながりとみなす間の長さ（全音符の何分の1以下か）。0 は「間の長さに関係なく全部つなげる」 */
export type StreamGap = 0 | 8 | 12 | 16 | 24 | 32;

export const STREAM_GAP_LABELS: [StreamGap, string][] = [
  [8, '8分以下'],
  [12, '12分以下'],
  [16, '16分以下'],
  [24, '24分以下'],
  [32, '32分以下'],
  [0, '間に関係なく全部'],
];

export interface PairCounts {
  /** ドン→ドン */
  dd: number;
  /** ドン→カッ */
  dk: number;
  /** カッ→ドン */
  kd: number;
  /** カッ→カッ */
  kk: number;
}

export interface MeasureColor {
  measureNo: number;
  textMeasure: number;
  start: number;
  end: number;
  don: number;
  ka: number;
  /** 大音符（ドン・カッ合わせて） */
  big: number;
  /** この小節で始まる「となり合う2つ」の数え（前のノーツがこの小節にあるもの） */
  pairs: PairCounts;
}

export interface Stream {
  /** つながりの最初と最後のノーツの時刻(ms) */
  start: number;
  end: number;
  /** ノーツの数 */
  count: number;
  /** 色の切り替わりの数（ドカ＋カド） */
  changes: number;
  /** 最初のノーツの小節番号 */
  measureNo: number;
  /** 最初のノーツの行（テキスト欄で移るため） */
  line: number;
}

export interface HandStats {
  don: number;
  ka: number;
  /** 紫ノーツの数（どちらの色にも入れない） */
  purple: number;
  pairs: PairCounts;
  /** 色の切り替わり ÷ となり合う2つの数（0〜1）。2つが無ければ 0 */
  changeRate: number;
  /** 2つ以上のノーツのつながり（時刻順） */
  streams: Stream[];
  /** いちばん長いつながり */
  longest: Stream | null;
  /** 同じ色が続いたいちばん長い数（つながりの中だけ） */
  longestSameColor: { count: number; color: 'don' | 'ka'; start: number; measureNo: number } | null;
  measures: MeasureColor[];
}

const emptyPairs = (): PairCounts => ({ dd: 0, dk: 0, kd: 0, kk: 0 });

/** 全音符の長さ(ms) */
const wholeMs = (bpm: number) => 240000 / Math.max(1e-6, Math.abs(bpm));

const cache = new WeakMap<TimedChart, Map<string, HandStats>>();

export function handStats(t: TimedChart, branch: number, gap: StreamGap = 16): HandStats {
  let byKey = cache.get(t);
  if (!byKey) cache.set(t, (byKey = new Map()));
  const key = `${branch}/${gap}`;
  const hit = byKey.get(key);
  if (hit) return hit;

  const mask = 1 << branch;
  const st: HandStats = {
    don: 0,
    ka: 0,
    purple: 0,
    pairs: emptyPairs(),
    changeRate: 0,
    streams: [],
    longest: null,
    longestSameColor: null,
    measures: [],
  };

  // 小節の入れ物
  const measureIdx = new Map<number, MeasureColor>();
  for (const m of t.measures) {
    if (!(m.branches & mask)) continue;
    const mc: MeasureColor = {
      measureNo: m.measureNo,
      textMeasure: m.textMeasure,
      start: m.startTime,
      end: m.endTime,
      don: 0,
      ka: 0,
      big: 0,
      pairs: emptyPairs(),
    };
    st.measures.push(mc);
    measureIdx.set(m.measureNo, mc);
  }

  // 対象のノーツを時刻順に（同じ時刻は書かれた順）
  const notes = t.notes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.branches & mask && isComboNote(n.kind))
    .sort((a, b) => a.n.time - b.n.time || a.i - b.i)
    .map(({ n }) => n);

  let prev: (typeof notes)[number] | null = null;
  let cur: Stream | null = null;
  let same: { count: number; color: 'don' | 'ka'; start: number; measureNo: number } | null = null;
  const closeStream = () => {
    if (cur && cur.count >= 2) {
      st.streams.push(cur);
      if (!st.longest || cur.count > st.longest.count) st.longest = cur;
    }
    cur = null;
  };
  const closeSame = () => {
    if (same && same.count >= 2 && (!st.longestSameColor || same.count > st.longestSameColor.count)) st.longestSameColor = { ...same };
    same = null;
  };

  for (const n of notes) {
    const color: 'don' | 'ka' | null = isDonLike(n.kind) ? 'don' : isKaLike(n.kind) ? 'ka' : null;
    const mc = measureIdx.get(n.measureNo);
    if (color === 'don') st.don++;
    else if (color === 'ka') st.ka++;
    else st.purple++;
    if (mc && color) {
      if (color === 'don') mc.don++;
      else mc.ka++;
      if (isBigNote(n.kind)) mc.big++;
    }
    if (!color) {
      // 紫ノーツはつながりを切る
      closeStream();
      closeSame();
      prev = null;
      continue;
    }
    const prevColor = prev ? (isDonLike(prev.kind) ? 'don' : 'ka') : null;
    const linked = prev !== null && (gap === 0 || n.time - prev.time <= wholeMs(prev.bpm) / gap + 0.5);
    if (linked && prev && prevColor) {
      const k = prevColor === 'don' ? (color === 'don' ? 'dd' : 'dk') : color === 'don' ? 'kd' : 'kk';
      st.pairs[k]++;
      const pm = measureIdx.get(prev.measureNo);
      if (pm) pm.pairs[k]++;
      if (!cur) cur = { start: prev.time, end: n.time, count: 1, changes: 0, measureNo: prev.measureNo, line: prev.line };
      cur.end = n.time;
      cur.count++;
      if (prevColor !== color) cur.changes++;
      if (same && same.color === color) same.count++;
      else {
        closeSame();
        same = prevColor === color ? { count: 2, color, start: prev.time, measureNo: prev.measureNo } : { count: 1, color, start: n.time, measureNo: n.measureNo };
      }
    } else {
      closeStream();
      closeSame();
      same = { count: 1, color, start: n.time, measureNo: n.measureNo };
    }
    prev = n;
  }
  closeStream();
  closeSame();

  const totalPairs = st.pairs.dd + st.pairs.dk + st.pairs.kd + st.pairs.kk;
  st.changeRate = totalPairs > 0 ? (st.pairs.dk + st.pairs.kd) / totalPairs : 0;
  byKey.set(key, st);
  return st;
}

/** 小節の色の割合（ドンの割合 0〜1）。ノーツが無ければ null */
export function donRatio(m: { don: number; ka: number }): number | null {
  const n = m.don + m.ka;
  return n > 0 ? m.don / n : null;
}

/** 色の切り替わりが多い小節（多い順、同じ数なら早い順） */
export function topChangeMeasures(st: HandStats, limit = 10): MeasureColor[] {
  return st.measures
    .filter((m) => m.pairs.dk + m.pairs.kd > 0)
    .sort((a, b) => b.pairs.dk + b.pairs.kd - (a.pairs.dk + a.pairs.kd) || a.start - b.start)
    .slice(0, limit);
}
