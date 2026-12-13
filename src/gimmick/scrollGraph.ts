/**
 * スクロール速度グラフの値（ノーツごとの見た目の速さ）。
 *
 * 見た目の速さは「同じ値なら同じ速さで流れる」ように、BPM に換算した値（見た目の BPM）で表す。
 * OpenTaiko の位置の式（src/preview/position.ts）から:
 * - ふつう（#NMSCROLL）: そのノーツの BPM × そのノーツの SCROLL
 * - #HBSCROLL: そのとき（ここではノーツの時刻）の BPM × #HISPEED × そのノーツの SCROLL
 * - #BMSCROLL: そのときの BPM × #HISPEED（SCROLL は使われない）
 * 複素数の SCROLL・HISPEED は大きさを使い、実部が負なら負（逆走）にする。
 */
import { NoteKind } from '../core/notes';
import { bpmPointAt, ScrollMode, type TimedChart } from '../core/timing';
import { visualBpm } from './scrollOps';

export interface ScrollPoint {
  time: number;
  visual: number;
  scroll: number;
  scrollIm: number;
  bpm: number;
  mode: ScrollMode;
  measureNo: number;
}

export interface ScrollSeries {
  points: ScrollPoint[];
  min: number;
  max: number;
  /** 複素数の SCROLL（縦の動き）を使うノーツがある */
  hasComplex: boolean;
}

const cache = new WeakMap<TimedChart, ScrollSeries[]>();

export function scrollSeries(t: TimedChart, branch: number): ScrollSeries {
  let arr = cache.get(t);
  if (!arr) cache.set(t, (arr = []));
  if (arr[branch]) return arr[branch];
  const mask = 1 << branch;
  const pts = t.bpmPoints[branch];
  const points: ScrollPoint[] = [];
  let min = Infinity;
  let max = -Infinity;
  let hasComplex = false;
  for (const n of t.notes) {
    if (!(n.branches & mask) || n.kind === NoteKind.Blank || n.kind === NoteKind.Unknown) continue;
    let visual: number;
    if (n.mode === ScrollMode.Normal || pts.length === 0) visual = visualBpm(n.bpm, { re: n.scrollRe, im: n.scrollIm });
    else {
      const p = bpmPointAt(pts, n.time);
      const hs = visualBpm(1, { re: p.hsRe, im: p.hsIm });
      visual = n.mode === ScrollMode.BM ? p.bpm * hs : visualBpm(p.bpm * hs, { re: n.scrollRe, im: n.scrollIm });
    }
    if (n.scrollIm !== 0) hasComplex = true;
    points.push({ time: n.time, visual, scroll: n.scrollRe, scrollIm: n.scrollIm, bpm: n.bpm, mode: n.mode, measureNo: n.measureNo });
    if (visual < min) min = visual;
    if (visual > max) max = visual;
  }
  points.sort((a, b) => a.time - b.time);
  if (!points.length) {
    min = 0;
    max = 0;
  }
  return (arr[branch] = { points, min, max, hasComplex });
}
