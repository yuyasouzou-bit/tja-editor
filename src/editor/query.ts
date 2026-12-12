/**
 * テキストの位置 ⇔ 譜面の時刻 の変換。
 * 3つのウィンドウで再生位置を共有するために使う（計算は timing.ts の結果だけを使う）。
 */
import { isNoteSymbolCode } from '../core/lexer';
import { isComboNote as isComboNoteKind } from '../core/notes';
import type { LineSpan, TimedChart, TimedEvent, TimedMeasure } from '../core/timing';

interface LineIndex {
  /** 行 → その行のノーツ行情報（分岐の絞り込み後） */
  spanByLine: Map<number, LineSpan>;
  /** 行 → その行の命令 */
  eventByLine: Map<number, TimedEvent>;
  /** 時刻順に並べたノーツ行 */
  spansByTime: LineSpan[];
  measures: TimedMeasure[];
}

const cache = new WeakMap<TimedChart, LineIndex[]>();

function index(t: TimedChart, branch: number): LineIndex {
  let arr = cache.get(t);
  if (!arr) cache.set(t, (arr = []));
  if (arr[branch]) return arr[branch];
  const mask = 1 << branch;
  const spanByLine = new Map<number, LineSpan>();
  const spans: LineSpan[] = [];
  for (const s of t.spans) {
    if (!(s.branches & mask)) continue;
    spanByLine.set(s.line, s);
    spans.push(s);
  }
  const eventByLine = new Map<number, TimedEvent>();
  for (const e of t.events) if (e.branches & mask && !eventByLine.has(e.line)) eventByLine.set(e.line, e);
  const spansByTime = [...spans].sort((a, b) => a.time0 - b.time0);
  const measures = t.measures.filter((m) => m.branches & mask);
  return (arr[branch] = { spanByLine, eventByLine, spansByTime, measures });
}

/** テキストの (行, 列) の時刻。譜面の外なら null */
export function timeAtPosition(t: TimedChart, lines: readonly string[], line: number, col: number, branch: number): number | null {
  const chart = t.chart;
  if (line < chart.startLine || (chart.endLine >= 0 && line > chart.endLine)) return null;
  const ix = index(t, branch);
  const s = ix.spanByLine.get(line);
  if (s) {
    const raw = lines[line] ?? '';
    let k = 0;
    const lim = Math.min(col, s.end);
    for (let p = s.start; p < lim; p++) if (isNoteSymbolCode(raw.charCodeAt(p))) k++;
    return s.time0 + s.dt * k;
  }
  const e = ix.eventByLine.get(line);
  if (e) return e.time;
  // 空行・コメント行・カンマだけの行など：次のノーツ行か命令の時刻
  const last = chart.endLine >= 0 ? chart.endLine : lines.length - 1;
  for (let l = line + 1; l <= last; l++) {
    const s2 = ix.spanByLine.get(l);
    if (s2) return s2.time0;
    const e2 = ix.eventByLine.get(l);
    if (e2) return e2.time;
  }
  // 最後まで何もなければ、直前の小節の終わり
  for (let i = ix.measures.length - 1; i >= 0; i--) if (ix.measures[i].lastLine <= line) return ix.measures[i].endTime;
  return 0;
}

/** 時刻 → テキストの (行, 列)。その時刻を含むノーツ行の文字の位置 */
export function positionAtTime(t: TimedChart, lines: readonly string[], time: number, branch: number): { line: number; col: number } | null {
  const ix = index(t, branch);
  const arr = ix.spansByTime;
  if (arr.length === 0) return null;
  let lo = 0;
  let hi = arr.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].time0 <= time + 1e-6) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const s = arr[ans];
  const raw = lines[s.line] ?? '';
  const k = s.dt > 0 ? Math.floor((time - s.time0) / s.dt + 1e-6) : 0;
  let count = 0;
  for (let p = s.start; p < s.end; p++) {
    if (isNoteSymbolCode(raw.charCodeAt(p))) {
      if (count === k) return { line: s.line, col: p };
      count++;
    }
  }
  return { line: s.line, col: s.end };
}

/** 時刻を含む小節 */
export function measureAtTime(t: TimedChart, time: number, branch: number): TimedMeasure | null {
  const ms = index(t, branch).measures;
  if (ms.length === 0) return null;
  let lo = 0;
  let hi = ms.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ms[mid].startTime <= time + 1e-6) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ms[ans];
}

/** 行がどの小節に属するか（テキストの小節番号＝書かれた順） */
export function measureOfLine(t: TimedChart, line: number): number {
  const ms = t.chart.measures;
  let lo = 0;
  let hi = ms.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ms[mid].firstLine <= line) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** 時刻を「分:秒.ミリ秒」に */
export function formatTime(ms: number): string {
  const sign = ms < 0 ? '-' : '';
  const a = Math.abs(ms) / 1000;
  const m = Math.floor(a / 60);
  const s = a - m * 60;
  return `${sign}${m}:${s.toFixed(3).padStart(6, '0')}`;
}

/** ある時刻の状態（プレビューやステータス表示用） */
export interface ChartStateAt {
  bpm: number;
  scrollRe: number;
  scrollIm: number;
  gogo: boolean;
  measure: TimedMeasure | null;
}

interface StateSnap {
  time: number;
  scrollRe: number;
  scrollIm: number;
  gogo: boolean;
}

const stateCache = new WeakMap<TimedChart, StateSnap[][]>();

function stateSnaps(t: TimedChart, branch: number): StateSnap[] {
  let arr = stateCache.get(t);
  if (!arr) stateCache.set(t, (arr = []));
  if (arr[branch]) return arr[branch];
  const mask = 1 << branch;
  const snaps: StateSnap[] = [];
  let cur: StateSnap = { time: -Infinity, scrollRe: 1, scrollIm: 0, gogo: false };
  for (const e of t.events) {
    if (!(e.branches & mask)) continue;
    if (e.type === 'scroll') cur = { ...cur, time: e.time, scrollRe: e.value, scrollIm: e.valueIm };
    else if (e.type === 'gogostart') cur = { ...cur, time: e.time, gogo: true };
    else if (e.type === 'gogoend') cur = { ...cur, time: e.time, gogo: false };
    else continue;
    snaps.push(cur);
  }
  // 時刻順に（同じ時刻なら書かれた順）
  const sorted = snaps.map((s, i) => ({ s, i })).sort((a, b) => a.s.time - b.s.time || a.i - b.i).map((x) => x.s);
  return (arr[branch] = sorted);
}

export function stateAtTime(t: TimedChart, time: number, branch: number): ChartStateAt {
  const snaps = stateSnaps(t, branch);
  let lo = 0;
  let hi = snaps.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (snaps[mid].time <= time + 1e-6) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const s = ans >= 0 ? snaps[ans] : { scrollRe: 1, scrollIm: 0, gogo: false };
  const pts = t.bpmPoints[branch];
  let bpm = t.initialBpm;
  if (pts.length) {
    // 二分探索（時刻が戻る譜面でも大きくは外れない）
    let a = 0;
    let b = pts.length - 1;
    let k = 0;
    while (a <= b) {
      const m = (a + b) >> 1;
      if (pts[m].time <= time) {
        k = m;
        a = m + 1;
      } else b = m - 1;
    }
    bpm = pts[k].bpm;
  }
  return { bpm, scrollRe: s.scrollRe, scrollIm: s.scrollIm, gogo: s.gogo, measure: measureAtTime(t, time, branch) };
}

/** 行ごとの情報（テキスト欄の左の数字に使う） */
export interface LineInfoTable {
  /** 行 → その行の終わりまでのコンボ数（ノーツ行だけ） */
  comboAtLineEnd: Map<number, number>;
  /** 行 → その行から始まる小節の番号（分岐ごとの小節番号） */
  measureStart: Map<number, number>;
}

const lineInfoCache = new WeakMap<TimedChart, LineInfoTable[]>();

export function lineInfo(t: TimedChart, branch: number): LineInfoTable {
  let arr = lineInfoCache.get(t);
  if (!arr) lineInfoCache.set(t, (arr = []));
  if (arr[branch]) return arr[branch];
  const mask = 1 << branch;
  const comboAtLineEnd = new Map<number, number>();
  const ix = index(t, branch);
  for (const s of ix.spanByLine.values()) comboAtLineEnd.set(s.line, 0);
  // ノーツは書かれた順。行ごとに数えて、行番号順に累計する
  const perLine = new Map<number, number>();
  for (const n of t.notes) {
    if (!(n.branches & mask)) continue;
    if (!isComboNoteKind(n.kind)) continue;
    perLine.set(n.line, (perLine.get(n.line) ?? 0) + 1);
  }
  const lines = [...comboAtLineEnd.keys()].sort((a, b) => a - b);
  let acc = 0;
  for (const l of lines) {
    acc += perLine.get(l) ?? 0;
    comboAtLineEnd.set(l, acc);
  }
  const measureStart = new Map<number, number>();
  for (const m of ix.measures) if (!measureStart.has(m.firstLine)) measureStart.set(m.firstLine, m.measureNo);
  return (arr[branch] = { comboAtLineEnd, measureStart });
}
