/**
 * レーンの「マーカー」（#BPMCHANGE・#SCROLL などの命令の印）のコピー・切り取り・貼り付け。
 *
 * - 位置はノーツと同じく「基準からの長さ（全音符いくつ分か）」で持つので、どの小節・BPM の所にも貼れる。
 * - #MEASURE（拍子）だけは小節の頭にしか置けないので、「小節いくつ分後ろか」で持つ。
 * - 貼り付け先の同じ位置に同じ命令があれば、2つ並べずに値だけを置き換える。
 */
import { deleteCommandLine, editCommandArg, type TextEdit } from '../core/edit';
import { fracAdd, fracCmp, fracSub, type Frac, ZERO } from '../core/frac';
import { lexLine } from '../core/lexer';
import type { TimedEvent, TimedEventType } from '../core/timing';
import { eventPos, joinOrDelete } from '../gimmick/scrollOps';
import { posKey, type LaneModel, type Pos } from './model';
import type { LaneChange } from './ops';

export interface MarkerItem {
  /** 基準からの長さ（全音符いくつ分か） */
  w: Frac;
  /** 基準の小節から何小節後ろか（#MEASURE のとき） */
  bar?: number;
  type: TimedEventType;
  /** '#SCROLL' のような名前 */
  name: string;
  arg: string;
}

/** 分岐の区切りなど、位置だけ動かすと譜面が壊れる命令はコピーしない */
const NOT_COPYABLE: ReadonlySet<TimedEventType> = new Set<TimedEventType>(['branchstart', 'branchend', 'n', 'e', 'm', 'section', 'levelhold']);
export const isCopyable = (e: TimedEvent) => !NOT_COPYABLE.has(e.type);

/** 切り取りのあと、分かれていたノーツの行をつなげ直す長さの上限（48文字×2行などの改行は崩さない） */
const JOIN_MAX = 48;

/** 命令の位置（譜面の頭からの長さ）。最後の小節より後ろの命令は譜面の終わりの位置 */
export function eventWhole(model: LaneModel, e: TimedEvent): Frac {
  const w = model.wholeOf(eventPos(e));
  if (w) return w;
  const last = model.measures[model.measures.length - 1];
  return last ? fracAdd(last.whole, last.len) : ZERO;
}

export interface MarkerClip {
  items: MarkerItem[];
  /** コピーできなかった命令（分岐の区切りなど）の数 */
  skipped: number;
  /** ほかのものと一緒に選ばれていたので外した #MEASURE の数 */
  measuresLeft: number;
  /** 実際にコピーした命令 */
  events: TimedEvent[];
}

/**
 * 選んだ命令をコピーする。base は貼り付けるときにカーソルに合わせる位置（null なら最初の命令）。
 * #MEASURE は小節の長さが変わって、ほかのものの位置がずれるので、#MEASURE だけを選んだときだけコピーする。
 */
export function copyMarkers(model: LaneModel, lines: readonly string[], events: readonly TimedEvent[], base: Frac | null, withNotes: boolean): MarkerClip {
  const ok = events.filter(isCopyable);
  const others = ok.filter((e) => e.type !== 'measure');
  const barsOnly = !withNotes && others.length === 0;
  const picked = (barsOnly ? ok : others)
    .map((e) => ({ e, w: eventWhole(model, e) }))
    .sort((a, b) => fracCmp(a.w, b.w) || a.e.line - b.e.line);
  const b0 = base ?? picked[0]?.w ?? ZERO;
  const bar0 = picked.length ? (model.byTm.get(picked[0].e.textMeasure)?.order ?? 0) : 0;
  const items = picked.map(({ e, w }): MarkerItem => {
    const tk = lexLine(lines[e.line] ?? '');
    const name = tk.name ?? e.name;
    const code = (lines[e.line] ?? '').slice(tk.codeStart, tk.codeEnd);
    const it: MarkerItem = { w: fracSub(w, b0), type: e.type, name, arg: code.slice(name.length).trim() };
    if (barsOnly) it.bar = (model.byTm.get(e.textMeasure)?.order ?? 0) - bar0;
    return it;
  });
  return { items, skipped: events.length - ok.length, measuresLeft: ok.length - picked.length, events: picked.map((x) => x.e) };
}

/** 命令の行を消す。小節の途中の命令で分かれていた短いノーツの行は、1行につなげ直す */
export function cutMarkerEdits(lines: readonly string[], events: readonly TimedEvent[]): TextEdit[] {
  const sorted = [...new Set(events.map((e) => e.line))].sort((a, b) => a - b);
  const set = new Set(sorted);
  return joinOrDelete(lines, sorted, (line) => {
    let a = line;
    let b = line;
    while (set.has(a)) a--;
    while (set.has(b)) b++;
    return (lines[a] ?? '').trim().length + (lines[b] ?? '').trim().replace(/,$/, '').length <= JOIN_MAX;
  });
}

/** 選んだ命令をただ消す（Delete キー） */
export function deleteMarkerEdits(lines: readonly string[], eventLines: Iterable<number>): TextEdit[] {
  return [...new Set(eventLines)].sort((a, b) => a - b).map((l) => deleteCommandLine(lines, l));
}

const textOf = (it: { name: string; arg: string }) => (it.arg === '' ? it.name : `${it.name} ${it.arg}`);
/** 同じ位置に「始まり」があるとき、「終わり」はその手前に入れないと、始まった直後に終わってしまう */
const OPENER: Partial<Record<TimedEventType, TimedEventType>> = { gogoend: 'gogostart', barlineon: 'barlineoff' };

export interface MarkerPaste {
  change: Required<Pick<LaneChange, 'commands' | 'lineEdits'>>;
  /** 貼り付けた位置と種類（貼ったあとに選び直すため） */
  placed: { key: string; type: TimedEventType }[];
  /** 譜面の外になって置けなかった数 */
  outside: number;
  /** 前からあった命令の値を置き換えた数 */
  replaced: number;
}

/** マーカーを位置 at に貼る書き換えを作る */
export function pasteMarkers(model: LaneModel, lines: readonly string[], at: Pos, items: readonly MarkerItem[]): MarkerPaste {
  const out: MarkerPaste = { change: { commands: [], lineEdits: [] }, placed: [], outside: 0, replaced: 0 };
  const base = model.wholeOf(at);
  const order = model.byTm.get(at.tm)?.order;
  if (!base || order === undefined) return { ...out, outside: items.length };
  const here = new Map<string, TimedEvent[]>();
  for (const e of model.events) {
    const w = eventWhole(model, e);
    const p = model.posOfWhole(w);
    if (!p) continue;
    const k = posKey(p);
    if (!here.has(k)) here.set(k, []);
    here.get(k)!.push(e);
  }
  /** 同じ行を2回書き換えないように、行ごとに最後の値だけを使う */
  const args = new Map<number, string>();
  for (const it of items) {
    let p: Pos | null;
    if (it.bar !== undefined) {
      const m = model.measures[order + it.bar];
      p = m ? { tm: m.tm, pos: ZERO } : null;
    } else p = model.posOfWhole(fracAdd(base, it.w));
    if (!p) {
      out.outside++;
      continue;
    }
    const key = posKey(p);
    out.placed.push({ key, type: it.type });
    const evs = (here.get(key) ?? []).sort((a, b) => a.line - b.line);
    const same = evs.filter((e) => e.type === it.type && e.name === it.name).pop();
    if (same) {
      if (same.arg !== it.arg) {
        args.set(same.line, it.arg);
        out.replaced++;
      }
      continue;
    }
    const opener = OPENER[it.type] ? evs.find((e) => e.type === OPENER[it.type]) : undefined;
    if (opener) out.change.lineEdits.push({ line: opener.line, from: 0, to: 0, insert: `${textOf(it)}\n` });
    else out.change.commands.push({ p, text: textOf(it) });
  }
  for (const [line, arg] of args) out.change.lineEdits.push(editCommandArg(lines, line, arg));
  return out;
}

/** 貼り付けた命令の行を、書き換えたあとの譜面から探す */
export function findPlaced(model: LaneModel, placed: MarkerPaste['placed']): number[] {
  const want = new Set(placed.map((x) => `${x.key}/${x.type}`));
  const out: number[] = [];
  for (const e of model.events) {
    const p = model.posOfWhole(eventWhole(model, e));
    if (p && want.has(`${posKey(p)}/${e.type}`)) out.push(e.line);
  }
  return out;
}
