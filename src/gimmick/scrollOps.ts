/**
 * ギミック支援（第3段階）：#SCROLL などの命令を、ノーツの位置に合わせて自動で書く。
 *
 * どれも「レーンの操作」と同じく LaneChange（入れる命令と、消す命令の行）を作るだけで、
 * 実際の書き換えは ops.ts → edit.ts（小節の途中なら行を分けて命令を入れる）に任せる。
 * 1回の操作は1回の Undo で戻せる。
 *
 * 見た目の計算は、プレビューと同じ OpenTaiko 0.7 の式（src/preview/position.ts）に従う:
 * - ふつうのスクロール: ノーツは「そのノーツの BPM × そのノーツの SCROLL」に比例した一定の速さで動く。
 *   なので、#SCROLL をノーツの直前に入れれば、ノーツ1つずつに別の速さを付けられる（二重スクロール）。
 * - #HBSCROLL / #BMSCROLL: ノーツの位置は「拍」で決まり、今の拍の進み（BPM × #HISPEED）で画面の全部が一緒に動く。
 *   #HISPEED 0 の間は拍が進まないので、画面のノーツが止まって見える。
 */
import { lastHeaderValue, type ParsedTja } from '../core/parser';
import { frac, ZERO } from '../core/frac';
import { NoteKind } from '../core/notes';
import { parseScrollArg, type Complex } from '../core/numbers';
import { bpmPointAt, ScrollMode, type TimedEvent, type TimedEventType, type TimedNote } from '../core/timing';
import { deleteCommandLine, type TextEdit } from '../core/edit';
import { lexLine } from '../core/lexer';
import { notePos, type LaneModel, type Pos } from '../lanes/model';
import type { LaneChange } from '../lanes/ops';

export class GimmickError extends Error {}

export type Ease = 'linear' | 'in' | 'out' | 'inout';
export const EASE_LABELS: Record<Ease, string> = {
  linear: 'まっすぐ',
  in: 'ゆっくり始まる',
  out: 'ゆっくり終わる',
  inout: '両はしがゆっくり',
};

export function ease(kind: Ease, f: number): number {
  const x = Math.max(0, Math.min(1, f));
  switch (kind) {
    case 'in':
      return x * x;
    case 'out':
      return 1 - (1 - x) * (1 - x);
    case 'inout':
      return x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x);
    default:
      return x;
  }
}

/** 小数を丸めた文字列（最大 digits 桁。-0 は 0） */
export function num(v: number, digits = 3): string {
  const r = Math.round(v * 10 ** digits) / 10 ** digits;
  return String(Object.is(r, -0) ? 0 : r);
}

/** #SCROLL の引数の文字列（複素数は "1+2i" の形） */
export function scrollText(c: Complex): string {
  const re = num(c.re);
  if (Math.abs(c.im) < 1e-9) return re;
  const im = num(c.im);
  return `${re}${c.im >= 0 ? '+' : ''}${im}i`;
}

/** 入力された SCROLL の値を読む（読めなければ null） */
export function readScroll(s: string): Complex | null {
  const t = s.trim();
  if (!t) return null;
  const c = parseScrollArg(t);
  return Number.isFinite(c.re) && Number.isFinite(c.im) ? c : null;
}

/** 書き出す値として同じか（小数3桁で丸めて比べる） */
const sameScroll = (a: Complex, b: Complex) => scrollText(a) === scrollText(b);

/** 命令の位置 */
export const eventPos = (e: TimedEvent): Pos => ({ tm: e.textMeasure, pos: e.divs > 0 ? frac(e.div, e.divs) : ZERO });

const isTarget = (n: TimedNote) => n.kind !== NoteKind.Blank && n.kind !== NoteKind.Unknown;

/** 譜面の最初の SCROLL（HEADSCROLL があればその値） */
function baseScroll(parsed: ParsedTja): Complex {
  const h = Number(lastHeaderValue(parsed, 'HEADSCROLL'));
  return { re: Number.isFinite(h) && lastHeaderValue(parsed, 'HEADSCROLL')?.trim() ? h : 1, im: 0 };
}

/** 位置 p の直前（p ちょうどの命令は含めない、incl なら含める）で効いている SCROLL */
export function scrollAt(model: LaneModel, parsed: ParsedTja, p: Pos, incl = false): Complex {
  let best: TimedEvent | null = null;
  let bestPos: Pos | null = null;
  for (const e of model.events) {
    if (e.type !== 'scroll') continue;
    const ep = eventPos(e);
    const c = model.cmp(ep, p);
    if (c > 0 || (c === 0 && !incl)) continue;
    if (!bestPos || model.cmp(ep, bestPos) > 0 || (model.cmp(ep, bestPos) === 0 && e.line > best!.line)) {
      best = e;
      bestPos = ep;
    }
  }
  return best ? { re: best.value, im: best.valueIm } : baseScroll(parsed);
}

/** [a, b] の中の、種類 types の命令（b を含むかは inclB） */
export function eventsIn(model: LaneModel, types: TimedEventType[], a: Pos, b: Pos, inclB: boolean): TimedEvent[] {
  return model.events.filter((e) => {
    if (!types.includes(e.type)) return false;
    const p = eventPos(e);
    const cb = model.cmp(p, b);
    return model.cmp(p, a) >= 0 && (cb < 0 || (inclB && cb === 0));
  });
}

/** 範囲の小節がすべて同じ分岐の扱い（分岐の外どうし、または同じ分岐の中）か確かめる */
function checkSameBranchKind(model: LaneModel, a: Pos, b: Pos) {
  if (!model.t.hasBranches) return;
  const ia = model.byTm.get(a.tm)?.order ?? 0;
  const ib = model.byTm.get(b.tm)?.order ?? ia;
  let mask = -1;
  for (const m of model.t.measures) {
    const lm = model.byTm.get(m.textMeasure);
    if (!lm || lm.order < ia || lm.order > ib || !(m.branches & (1 << model.branch))) continue;
    if (mask === -1) mask = m.branches;
    else if (mask !== m.branches) throw new GimmickError('分岐の外と中をまたぐ範囲には入れられません。分岐の中だけ、または外だけを選んでください');
  }
}

interface ScrollPlan {
  /** 消す #SCROLL の範囲 [from, to]（toIncl で to ちょうどを含む） */
  clearFrom: Pos;
  clearTo: Pos;
  clearToIncl: boolean;
  /** 位置ごとの SCROLL（位置の順） */
  sets: { p: Pos; v: Complex }[];
  /** 範囲の後ろで元の SCROLL に戻す位置と値 */
  restore?: { p: Pos; v: Complex };
}

/** 計画 → LaneChange。値が変わるところにだけ #SCROLL を入れる */
function planToChange(model: LaneModel, parsed: ParsedTja, lines: readonly string[], plan: ScrollPlan): LaneChange {
  const old = eventsIn(model, ['scroll'], plan.clearFrom, plan.clearTo, plan.clearToIncl);
  const lineEdits = old.map((e) => deleteCommandLine(lines, e.line));
  const commands: { p: Pos; text: string }[] = [];
  let prev = scrollAt(model, parsed, plan.clearFrom);
  const sets = [...plan.sets].sort((x, y) => model.cmp(x.p, y.p));
  for (const s of sets) {
    if (sameScroll(s.v, prev)) continue;
    commands.push({ p: s.p, text: `#SCROLL ${scrollText(s.v)}` });
    prev = s.v;
  }
  if (plan.restore && !sameScroll(plan.restore.v, prev)) commands.push({ p: plan.restore.p, text: `#SCROLL ${scrollText(plan.restore.v)}` });
  return { commands, lineEdits };
}

/** ノーツ（notes の番号）の位置の順に並べる */
function sortByPos(model: LaneModel, idx: number[]): number[] {
  return [...new Set(idx)].filter((i) => model.notes[i] && isTarget(model.notes[i])).sort((a, b) => model.cmp(notePos(model.notes[a]), notePos(model.notes[b])));
}

/** 位置 p より後ろで、次にノーツか小節の頭が来る位置（なければ null） */
function nextStop(model: LaneModel, p: Pos): Pos | null {
  let best: Pos | null = null;
  const m = model.byTm.get(p.tm);
  const nm = m ? model.measures[m.order + 1] : undefined;
  if (nm) best = { tm: nm.tm, pos: ZERO };
  for (const n of model.notes) {
    if (!isTarget(n)) continue;
    const q = notePos(n);
    if (model.cmp(q, p) <= 0) continue;
    if (!best || model.cmp(q, best) < 0) best = q;
    break; // notes は時刻順。最初の後ろのノーツで十分（時刻が戻る譜面でも小節の頭で止まる）
  }
  return best;
}

/**
 * ノーツごとに SCROLL を決めて書く（二重スクロールなど）。
 * valueOf(i) が null のノーツは今の SCROLL のまま。選んだ範囲の中にある #SCROLL は書き直し、
 * 最後のノーツの後ろ（次のノーツか小節の頭）で元の SCROLL に戻す。
 */
export function perNoteScroll(
  model: LaneModel,
  parsed: ParsedTja,
  lines: readonly string[],
  targets: number[],
  valueOf: (n: TimedNote, k: number) => Complex | null,
): LaneChange {
  // TimedChart.notes の番号 → model.notes の番号
  const rev = new Map<number, number>();
  model.noteIdx.forEach((ti, mi) => rev.set(ti, mi));
  // 連打の頭を選んだら、終わりも入れる
  const withEnds = [...targets];
  for (const i of targets) {
    const n = model.notes[i];
    const j = n && n.endIdx >= 0 ? rev.get(n.endIdx) : undefined;
    if (j !== undefined) withEnds.push(j);
  }
  const idx = sortByPos(model, withEnds);
  if (idx.length === 0) throw new GimmickError('ノーツを選んでください（クリック・ドラッグ・Shift+←→）');
  const A = notePos(model.notes[idx[0]]);
  const B = notePos(model.notes[idx[idx.length - 1]]);
  checkSameBranchKind(model, A, B);
  const chosen = new Map<number, Complex>();
  let k = 0;
  for (const i of idx) {
    const n = model.notes[i];
    if (n.kind === NoteKind.RollEnd) continue; // 連打の終わりは頭と同じ値にする（下で）
    const v = valueOf(n, k++);
    if (v) chosen.set(i, v);
  }
  // 連打の終わり：頭と同じ
  for (const i of idx) {
    const n = model.notes[i];
    if (n.kind !== NoteKind.RollEnd || n.headIdx < 0) continue;
    const hi = rev.get(n.headIdx);
    if (hi !== undefined && chosen.has(hi)) chosen.set(i, chosen.get(hi)!);
  }
  const sets: { p: Pos; v: Complex }[] = [];
  for (let i = 0; i < model.notes.length; i++) {
    const n = model.notes[i];
    if (!isTarget(n)) continue;
    const p = notePos(n);
    if (model.cmp(p, A) < 0 || model.cmp(p, B) > 0) continue;
    sets.push({ p, v: chosen.get(i) ?? { re: n.scrollRe, im: n.scrollIm } });
  }
  const after = scrollAt(model, parsed, B, true);
  const rp = nextStop(model, B);
  let restore: ScrollPlan['restore'];
  if (rp && eventsIn(model, ['scroll'], B, rp, true).every((e) => model.cmp(eventPos(e), B) === 0)) restore = { p: rp, v: after };
  return planToChange(model, parsed, lines, { clearFrom: A, clearTo: B, clearToIncl: true, sets, restore });
}

/** 二重スクロールの切り替えの単位：'notes' = ノーツ1つごと、数 g = 1/g 小節ごと（1 = 1小節ごと） */
export type AlternateUnit = 'notes' | number;

export const ALTERNATE_UNIT_LABELS: [string, string][] = [
  ['notes', 'ノーツ1つごと'],
  ['1', '1小節ごと'],
  ['2', '1/2小節ごと'],
  ['4', '1/4小節ごと'],
  ['8', '1/8小節ごと'],
  ['16', '1/16小節ごと'],
  ['32', '1/32小節ごと'],
];

/**
 * 位置 p が、小節を g 個に分けた区切りの、譜面の頭から何番目の区切りにあるか。
 * 小節の長さ（#MEASURE）に関係なく、1小節をいつも g 個に分けて数える（小節換算）。
 */
export function blockIndex(model: LaneModel, p: Pos, g: number): number {
  const m = model.byTm.get(p.tm);
  const order = m?.order ?? 0;
  const k = Math.floor((p.pos.n * g) / p.pos.d + 1e-9);
  return order * g + Math.min(g - 1, Math.max(0, k));
}

/** 位置 p が、小節を g 個に分けた区切りのちょうど頭にあるか */
export function isBlockHead(p: Pos, g: number): boolean {
  return (p.pos.n * g) % p.pos.d === 0;
}

export interface AlternateOptions {
  /** 区切りの頭ちょうどにあるノーツだけ、どの区切りでも v にする（unit が数のときだけ） */
  headsOnly?: boolean;
  /** v にしたノーツを大音符にする */
  big?: boolean;
}

/** 大音符にしたときの記号（ドン・カッ・連打。ほかは変えない） */
const BIG_OF: Record<string, string> = { '1': '3', '2': '4', '5': '6' };

/**
 * 1つおきに SCROLL を変える（二重スクロール）。
 * - unit が 'notes'：1つ目のノーツはそのまま、2つ目から1つおき。
 * - unit が数 g：1/g 小節ごとの区切りで切り替える。最初のノーツがある区切りはそのまま、
 *   次の区切りの中のノーツはすべて v、その次はそのまま…。ノーツのない区切りも1つと数える。
 * - headsOnly：交互にはせず、区切りの頭にあるノーツだけをすべて v にする。
 * - big：v にしたノーツだけを大音符にする。
 */
export function alternateScroll(
  model: LaneModel,
  parsed: ParsedTja,
  lines: readonly string[],
  targets: number[],
  v: Complex,
  unit: AlternateUnit = 'notes',
  opts: AlternateOptions = {},
): LaneChange {
  const g = unit === 'notes' ? 0 : Math.max(1, Math.round(unit));
  let first: number | null = null;
  const hit = (n: TimedNote, k: number): boolean => {
    if (!g) return k % 2 === 1;
    if (opts.headsOnly) return isBlockHead(notePos(n), g);
    const b = blockIndex(model, notePos(n), g);
    if (first === null) first = b; // valueOf はノーツの位置の順に呼ばれる
    return Math.abs(b - first) % 2 === 1;
  };
  const changed: TimedNote[] = [];
  const out = perNoteScroll(model, parsed, lines, targets, (n, k) => {
    if (!hit(n, k)) return null;
    changed.push(n);
    return v;
  });
  if (g && opts.headsOnly && changed.length === 0) throw new GimmickError('選んだ中に、区切りの頭にあるノーツがありません');
  if (opts.big) out.notes = changed.filter((n) => BIG_OF[n.ch]).map((n) => ({ p: notePos(n), ch: BIG_OF[n.ch] }));
  return out;
}

/** グリッドの位置を [a, b) で並べる */
function gridPoints(model: LaneModel, a: Pos, b: Pos, grid: number): Pos[] {
  const out: Pos[] = [];
  // a がグリッドに乗っていなくても、a から始める
  let p = a;
  for (let guard = 0; guard < 100000 && model.cmp(p, b) < 0; guard++) {
    out.push(p);
    const q = model.step(p, grid, 1);
    if (model.cmp(q, p) <= 0) break;
    p = q;
  }
  return out;
}

export interface CurveOptions {
  from: Complex;
  to: Complex;
  ease: Ease;
  /** 'notes' = ノーツごと、数 = その細かさのグリッドごと */
  step: 'notes' | number;
  /** 範囲の後ろを元の SCROLL に戻す */
  restore: boolean;
}

/**
 * スクロールのカーブ：範囲 [a, b) の SCROLL を from から to へ少しずつ変える。
 * 最初の位置が from、最後の位置が to。途中は時刻の割合で決める。範囲の中の #SCROLL は書き直す。
 */
export function scrollCurve(model: LaneModel, parsed: ParsedTja, lines: readonly string[], a: Pos, b: Pos, o: CurveOptions): LaneChange {
  if (model.cmp(a, b) >= 0) throw new GimmickError('範囲を選んでください（Shift+←→ かドラッグ）');
  checkSameBranchKind(model, a, b);
  let pts: Pos[];
  if (o.step === 'notes') {
    pts = model.notes.filter(isTarget).map(notePos).filter((p) => model.cmp(p, a) >= 0 && model.cmp(p, b) < 0);
    pts = pts.filter((p, i) => i === 0 || model.cmp(p, pts[i - 1]) !== 0);
  } else pts = gridPoints(model, a, b, o.step);
  if (pts.length === 0) throw new GimmickError('範囲の中にノーツがありません');
  const t0 = model.timeAt(pts[0]);
  const t1 = model.timeAt(pts[pts.length - 1]);
  const sets = pts.map((p, i) => {
    const f = pts.length === 1 ? 1 : t1 > t0 ? (model.timeAt(p) - t0) / (t1 - t0) : i / (pts.length - 1);
    const e = ease(o.ease, f);
    return { p, v: { re: o.from.re + (o.to.re - o.from.re) * e, im: o.from.im + (o.to.im - o.from.im) * e } };
  });
  const restore = o.restore && eventsIn(model, ['scroll'], b, b, true).length === 0 ? { p: b, v: scrollAt(model, parsed, b) } : undefined;
  return planToChange(model, parsed, lines, { clearFrom: a, clearTo: b, clearToIncl: false, sets, restore });
}

// ---------------------------------------------------------------- 見た目の速さ

/**
 * 見た目の速さ（ふつうのスクロールでの「BPM × SCROLL」。この値が同じなら同じ速さで流れる）。
 * 複素数の SCROLL では大きさ（|SCROLL|）を使う。
 */
export function visualBpm(bpm: number, s: Complex): number {
  const mag = s.im === 0 ? s.re : Math.hypot(s.re, s.im) * (s.re < 0 ? -1 : 1);
  return bpm * mag;
}

/** 見た目の BPM を target にするための SCROLL（今の向き・複素数の向きは保つ） */
export function scrollForVisual(target: number, bpm: number, current: Complex): Complex {
  if (!Number.isFinite(target) || bpm === 0) throw new GimmickError('数が読めません');
  const mag = Math.hypot(current.re, current.im);
  if (current.im === 0 || mag === 0) return { re: (target / bpm) * (current.re < 0 ? -1 : 1), im: 0 };
  const k = Math.abs(target / bpm) / mag;
  return { re: current.re * k, im: current.im * k };
}

/**
 * 範囲 [a, b) の BPM 変化の位置に #SCROLL を入れて、見た目の速さ（BPM × SCROLL）を a の時のまま保つ。
 * 範囲の中の #SCROLL は書き直し、b で元の SCROLL に戻す。
 */
export function keepVisualSpeed(model: LaneModel, parsed: ParsedTja, lines: readonly string[], a: Pos, b: Pos): LaneChange {
  if (model.cmp(a, b) >= 0) throw new GimmickError('範囲を選んでください（Shift+←→ かドラッグ）');
  checkSameBranchKind(model, a, b);
  const s0 = scrollAt(model, parsed, a, true);
  const bpm0 = bpmPointAt(model.t.bpmPoints[model.branch], model.timeAt(a) + 0.001).bpm;
  const V = visualBpm(bpm0, s0);
  const bpms = eventsIn(model, ['bpm'], a, b, false).filter((e) => model.cmp(eventPos(e), a) > 0);
  if (bpms.length === 0) throw new GimmickError('範囲の中に BPM の変化（#BPMCHANGE）がありません');
  const sets: { p: Pos; v: Complex }[] = [{ p: a, v: s0 }];
  for (const e of bpms) sets.push({ p: eventPos(e), v: scrollForVisual(V, e.value, s0) });
  const restore = eventsIn(model, ['scroll'], b, b, true).length === 0 ? { p: b, v: scrollAt(model, parsed, b) } : undefined;
  return planToChange(model, parsed, lines, { clearFrom: a, clearTo: b, clearToIncl: false, sets, restore });
}

// ---------------------------------------------------------------- ひな形（#HBSCROLL と #HISPEED）

/** 位置 p で効いているスクロールの種類と #HISPEED */
export function modeAt(model: LaneModel, p: Pos): { mode: ScrollMode; hs: Complex } {
  let mode = ScrollMode.Normal;
  let hs: Complex = { re: 1, im: 0 };
  const evs = model.events
    .filter((e) => ['hbscroll', 'bmscroll', 'nmscroll', 'hispeed'].includes(e.type) && model.cmp(eventPos(e), p) < 0)
    .sort((x, y) => model.cmp(eventPos(x), eventPos(y)) || x.line - y.line);
  for (const e of evs) {
    if (e.type === 'hbscroll') mode = ScrollMode.HB;
    else if (e.type === 'bmscroll') mode = ScrollMode.BM;
    else if (e.type === 'nmscroll') mode = ScrollMode.Normal;
    else hs = { re: e.value, im: e.valueIm };
  }
  return { mode, hs };
}

/**
 * 範囲 [a, b) で、画面のノーツ全部の流れる速さを k 倍にする（k = 0 なら止まる）。
 * #HBSCROLL（もう HB/BM なら入れない）と #HISPEED k を a に、元の #HISPEED を b に入れる。
 * HB のノーツは「拍」で位置が決まるので、止まっている間・速い間も、ノーツは自分の時刻ちょうどに判定枠に来る。
 * a より後ろは HBSCROLL のままになる（後ろのノーツも同じ流れ方にするため）。
 */
export function hispeedSection(model: LaneModel, a: Pos, b: Pos, k: number): { change: LaneChange; notesInside: number; addedHb: boolean } {
  if (model.cmp(a, b) >= 0) throw new GimmickError('範囲を選んでください（Shift+←→ かドラッグ）');
  if (!Number.isFinite(k) || k < 0) throw new GimmickError('速さの倍率は 0 以上の数にしてください');
  checkSameBranchKind(model, a, b);
  if (eventsIn(model, ['hispeed'], a, b, true).length) throw new GimmickError('範囲の中（またはその終わり）にもう #HISPEED があります。先に消してください');
  const { mode, hs } = modeAt(model, a);
  const commands: { p: Pos; text: string }[] = [];
  const addedHb = mode === ScrollMode.Normal;
  if (addedHb) commands.push({ p: a, text: '#HBSCROLL' });
  commands.push({ p: a, text: `#HISPEED ${scrollText({ re: hs.re * k, im: hs.im * k })}` });
  commands.push({ p: b, text: `#HISPEED ${scrollText(hs)}` });
  const notesInside = model.notes.filter((n) => {
    if (!isTarget(n)) return false;
    const p = notePos(n);
    return model.cmp(p, a) > 0 && model.cmp(p, b) < 0;
  }).length;
  return { change: { commands }, notesInside, addedHb };
}

/** 範囲のノーツの SCROLL をそれぞれ反対向きにする（逆走） */
export function reverseScroll(model: LaneModel, parsed: ParsedTja, lines: readonly string[], targets: number[]): LaneChange {
  return perNoteScroll(model, parsed, lines, targets, (n) => ({ re: -n.scrollRe, im: -n.scrollIm }));
}

/**
 * 範囲のノーツを縦から来るようにする。速さ（|SCROLL|）は今のまま。
 * from 'below' = 下から（OpenTaiko では虚数が正だと下）、'above' = 上から。太鼓さん次郎（近似）では上下が逆。
 */
export function verticalScroll(model: LaneModel, parsed: ParsedTja, lines: readonly string[], targets: number[], from: 'below' | 'above'): LaneChange {
  return perNoteScroll(model, parsed, lines, targets, (n) => {
    const mag = Math.hypot(n.scrollRe, n.scrollIm) || 1;
    return { re: 0, im: from === 'below' ? mag : -mag };
  });
}

// ---------------------------------------------------------------- 解除（元に戻す）

const MODE_TYPES: TimedEventType[] = ['hbscroll', 'bmscroll', 'nmscroll'];
const MODE_TEXT: Record<ScrollMode, string> = { [ScrollMode.Normal]: '#NMSCROLL', [ScrollMode.HB]: '#HBSCROLL', [ScrollMode.BM]: '#BMSCROLL' };
const modeOf = (t: TimedEventType) => (t === 'hbscroll' ? ScrollMode.HB : t === 'bmscroll' ? ScrollMode.BM : ScrollMode.Normal);

export interface ClearResult {
  change: LaneChange;
  /** 消した命令の数（範囲の終わりで要らなくなった命令も含む） */
  removed: number;
  /** 範囲の後ろの流れ方を変えないように、範囲の終わりに入れた命令 */
  restored: string[];
}

/**
 * 範囲 [a, b) のスクロールのギミックを消して、範囲の前の流れ方に戻す（b = null なら譜面の終わりまで）。
 * all = false なら #SCROLL だけ、true なら #HISPEED・#HBSCROLL・#BMSCROLL・#NMSCROLL も消す。
 * 範囲の後ろは今までと同じに流れるように、b で元の値を入れ直す（もう同じ値になる b ちょうどの命令は消す）。
 */
export function clearGimmicks(model: LaneModel, parsed: ParsedTja, lines: readonly string[], a: Pos, b: Pos | null, all: boolean): ClearResult {
  if (b && model.cmp(a, b) >= 0) throw new GimmickError('範囲を選んでください（Shift+←→ かドラッグ）');
  checkSameBranchKind(model, a, b ?? (model.measures.length ? { tm: model.measures[model.measures.length - 1].tm, pos: ZERO } : a));
  const types: TimedEventType[] = all ? ['scroll', 'hispeed', ...MODE_TYPES] : ['scroll'];
  const inside = model.events.filter((e) => {
    if (!types.includes(e.type)) return false;
    const p = eventPos(e);
    return model.cmp(p, a) >= 0 && (!b || model.cmp(p, b) < 0);
  });
  if (inside.length === 0) {
    throw new GimmickError(all ? '範囲の中にスクロールのギミック（#SCROLL・#HISPEED・#HBSCROLL など）がありません' : '範囲の中に #SCROLL がありません');
  }
  const del = new Set(inside.map((e) => e.line));
  const commands: { p: Pos; text: string }[] = [];
  const restored: string[] = [];
  if (b) {
    const atB = (ts: TimedEventType[]) => model.events.filter((e) => ts.includes(e.type) && model.cmp(eventPos(e), b) === 0).sort((x, y) => x.line - y.line);
    /** b ちょうどの命令：最後のものが新しい値と同じなら全部要らない。命令がなく値が変わるなら入れ直す */
    const fix = (ts: TimedEventType[], same: (e: TimedEvent) => boolean, changed: boolean, text: string) => {
      const evs = atB(ts);
      if (evs.length) {
        if (same(evs[evs.length - 1])) evs.forEach((e) => del.add(e.line));
      } else if (changed) {
        commands.push({ p: b, text });
        restored.push(text);
      }
    };
    if (all) {
      const before = modeAt(model, a);
      const old = modeAt(model, b);
      fix(MODE_TYPES, (e) => modeOf(e.type) === before.mode, before.mode !== old.mode, MODE_TEXT[old.mode]);
      fix(['hispeed'], (e) => sameScroll({ re: e.value, im: e.valueIm }, before.hs), !sameScroll(before.hs, old.hs), `#HISPEED ${scrollText(old.hs)}`);
    }
    const sBefore = scrollAt(model, parsed, a);
    const sOld = scrollAt(model, parsed, b);
    fix(['scroll'], (e) => sameScroll({ re: e.value, im: e.valueIm }, sBefore), !sameScroll(sBefore, sOld), `#SCROLL ${scrollText(sOld)}`);
  }
  const tmOf = new Map(model.events.map((e) => [e.line, e.textMeasure]));
  const busy = new Set(commands.map((c) => c.p.tm));
  const lineEdits = joinOrDelete(lines, [...del].sort((x, y) => x - y), (l) => !busy.has(tmOf.get(l) ?? -1));
  return { change: { commands, lineEdits }, removed: del.size, restored };
}

/** ノーツだけの行（小節の途中の切れ端）か */
const isNoteFragment = (raw: string | undefined) => raw !== undefined && /^\s*[0-9A-Za-z]+,?\s*$/.test(raw);

/**
 * 命令の行を消す。ギミックのツールが小節の途中に命令を入れて行を分けた所は、
 * 命令を消したあと前後のノーツの行を1行につなげ直す（"1" "#SCROLL 2" "1," → "11,"）。
 * canJoin(line) が false の行の並びや、コメントのある行はつながない。
 */
export function joinOrDelete(lines: readonly string[], sorted: number[], canJoin: (line: number) => boolean): TextEdit[] {
  const edits: TextEdit[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    const run = sorted.slice(i, j + 1);
    const prev = run[0] - 1;
    const next = run[run.length - 1] + 1;
    const plain = run.every((l) => lexLine(lines[l]).commentStart < 0 && canJoin(l));
    const prevRaw = lines[prev];
    if (plain && isNoteFragment(prevRaw) && !prevRaw.trim().endsWith(',') && isNoteFragment(lines[next])) {
      const end = prevRaw.trimEnd().length;
      let to = prevRaw.length + 1;
      for (const l of run) to += lines[l].length + 1;
      to += lines[next].length - lines[next].trimStart().length;
      edits.push({ line: prev, from: end, to, insert: '' });
    } else edits.push(...run.map((l) => deleteCommandLine(lines, l)));
    i = j + 1;
  }
  return edits;
}

/**
 * 選んだノーツのギミックを解除する。最初のノーツから、最後のノーツの次の位置（次のノーツか小節の頭）の手前までを消す。
 * ギミックのツールは最後のノーツの次の位置で元に戻す #SCROLL を入れるので、それも要らなくなれば消える。
 */
export function clearGimmicksOfNotes(model: LaneModel, parsed: ParsedTja, lines: readonly string[], targets: number[], all: boolean): ClearResult {
  const rev = new Map<number, number>();
  model.noteIdx.forEach((ti, mi) => rev.set(ti, mi));
  const withEnds = [...targets];
  for (const i of targets) {
    const n = model.notes[i];
    const j = n && n.endIdx >= 0 ? rev.get(n.endIdx) : undefined;
    if (j !== undefined) withEnds.push(j);
  }
  const idx = sortByPos(model, withEnds);
  if (idx.length === 0) throw new GimmickError('範囲かノーツを選んでください（クリック・ドラッグ・Shift+←→）');
  const A = notePos(model.notes[idx[0]]);
  const last = notePos(model.notes[idx[idx.length - 1]]);
  return clearGimmicks(model, parsed, lines, A, nextStop(model, last), all);
}
