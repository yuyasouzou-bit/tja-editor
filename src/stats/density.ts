/**
 * 密度と統計（1秒あたりのノーツ数など）。
 * 時刻は timing.ts の結果だけを使う（プレビュー・レーンと同じ計算）。
 * 数えるのはコンボになるノーツ（ドン・カッ・大音符など）。連打・風船は別に数える。
 */
import { NoteKind, isBalloonLike, isBigNote, isComboNote, isDonLike, isDrumroll, isKaLike } from '../core/notes';
import type { TimedChart } from '../core/timing';

export interface DensityStats {
  combo: number;
  don: number;
  ka: number;
  donBig: number;
  kaBig: number;
  /** その他のコンボノーツ（紫ノーツなど） */
  otherCombo: number;
  rolls: number;
  /** 連打（風船を除く）の合計秒数 */
  rollSeconds: number;
  balloons: number;
  /** 風船の打数の合計 */
  balloonHits: number;
  /** 最初と最後のノーツの時刻(ms)。ノーツが無ければ 0 */
  firstTime: number;
  lastTime: number;
  /** 平均密度（コンボ数 ÷ 最初から最後までの秒数） */
  avgNps: number;
  /** いちばん密度が高い1秒（その1秒に入るノーツの数と、始まりの時刻） */
  max1s: { count: number; start: number };
  /** コンボノーツの時刻（時刻順） */
  times: Float64Array;
}

const cache = new WeakMap<TimedChart, DensityStats[]>();

export function densityStats(t: TimedChart, branch: number): DensityStats {
  let arr = cache.get(t);
  if (!arr) cache.set(t, (arr = []));
  if (arr[branch]) return arr[branch];
  const mask = 1 << branch;
  const st: DensityStats = {
    combo: 0,
    don: 0,
    ka: 0,
    donBig: 0,
    kaBig: 0,
    otherCombo: 0,
    rolls: 0,
    rollSeconds: 0,
    balloons: 0,
    balloonHits: 0,
    firstTime: 0,
    lastTime: 0,
    avgNps: 0,
    max1s: { count: 0, start: 0 },
    times: new Float64Array(0),
  };
  const times: number[] = [];
  for (const n of t.notes) {
    if (!(n.branches & mask)) continue;
    const k = n.kind;
    if (isComboNote(k)) {
      times.push(n.time);
      st.combo++;
      if (isDonLike(k)) {
        if (isBigNote(k)) st.donBig++;
        else st.don++;
      } else if (isKaLike(k)) {
        if (isBigNote(k)) st.kaBig++;
        else st.ka++;
      } else st.otherCombo++;
    } else if (isDrumroll(k)) {
      st.rolls++;
      if (n.endIdx >= 0) st.rollSeconds += Math.max(0, t.notes[n.endIdx].time - n.time) / 1000;
    } else if (isBalloonLike(k)) {
      st.balloons++;
      st.balloonHits += n.balloon;
    } else if (k === NoteKind.Bomb) {
      // 爆弾は数えない
    }
  }
  times.sort((a, b) => a - b);
  st.times = Float64Array.from(times);
  if (times.length) {
    st.firstTime = times[0];
    st.lastTime = times[times.length - 1];
    const dur = (st.lastTime - st.firstTime) / 1000;
    st.avgNps = dur > 0 ? st.combo / dur : st.combo;
    // 1秒の窓 [start, start+1000) に入るノーツの最大数（窓の頭をノーツに合わせて調べれば十分）
    let j = 0;
    for (let i = 0; i < times.length; i++) {
      if (j < i) j = i;
      while (j + 1 < times.length && times[j + 1] < times[i] + 1000) j++;
      const c = j - i + 1;
      if (c > st.max1s.count) st.max1s = { count: c, start: times[i] };
    }
  }
  return (arr[branch] = st);
}

/** times の中で [a, b) に入る数 */
export function countIn(times: Float64Array, a: number, b: number): number {
  return lowerBound(times, b) - lowerBound(times, a);
}

function lowerBound(times: Float64Array, x: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 1秒ごとの密度：'sliding' は前後0.5秒（その時刻を真ん中にした1秒）、'bucket' は0秒から1秒ずつ区切った値 */
export function npsAt(st: DensityStats, time: number, mode: 'sliding' | 'bucket'): number {
  if (mode === 'sliding') return countIn(st.times, time - 500, time + 500);
  const k = Math.floor(time / 1000);
  return countIn(st.times, k * 1000, (k + 1) * 1000);
}

/** 瞬間の密度：そのノーツと次のノーツの間隔から（同じ時刻のノーツは数えない）。[時刻, 1秒あたり] の並び */
export function instantSeries(st: DensityStats): Float64Array {
  const ts = st.times;
  const out: number[] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const gap = ts[i + 1] - ts[i];
    if (gap <= 0.001) continue;
    out.push(ts[i], 1000 / gap);
  }
  return Float64Array.from(out);
}

export interface MeasureDensity {
  measureNo: number;
  start: number;
  end: number;
  count: number;
  nps: number;
}

/** 小節ごとの密度（その小節のノーツ数 ÷ 小節の長さ） */
export function measureSeries(t: TimedChart, st: DensityStats, branch: number): MeasureDensity[] {
  const mask = 1 << branch;
  const out: MeasureDensity[] = [];
  for (const m of t.measures) {
    if (!(m.branches & mask)) continue;
    const len = m.endTime - m.startTime;
    const count = countIn(st.times, m.startTime, m.endTime);
    out.push({ measureNo: m.measureNo, start: m.startTime, end: m.endTime, count, nps: len > 0 ? (count * 1000) / len : 0 });
  }
  return out;
}
