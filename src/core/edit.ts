/**
 * レーンでの編集を「小節の文字の書き換え」に変える（このツールの心臓部）。
 *
 * 決まり（何も消さない）:
 * - 触った小節だけを書き換え、ほかの小節・コメント・空行・命令はそのまま。
 * - 置ける細かさなら、小節の文字数と改行の位置を変えず、その文字だけを書き換える。
 * - 入りきらない細かさのときだけ文字数を増やす。増やし方は設定に従う
 *   （'min' = 必要最小限 / 'fixed96' = 96文字（48×2行）を基本にする）。
 * - 命令を小節の途中に入れるときは、その位置で行を分けて間に入れる（小節は分かれない）。
 */
import type { ChartBlock, CourseSection, HeaderItem } from './parser';
import { isNoteSymbolCode, lexLine } from './lexer';
import { lcm, type Frac } from './frac';

/** 1行の中の書き換え。[from, to) を insert に置き換える（insert は改行を含んでよい） */
export interface TextEdit {
  line: number;
  from: number;
  to: number;
  insert: string;
}

export interface MeasureEditRequest {
  /** ノーツの書き換え（ch '0' で消す） */
  notes: { pos: Frac; ch: string }[];
  /** 命令を入れる（text は '#BPMCHANGE 200' のような1行） */
  commands: { pos: Frac; text: string }[];
}

export interface EditOptions {
  width: 'min' | 'fixed96';
}

export class EditError extends Error {}

interface Segment {
  line: number;
  start: number;
  end: number;
  /** 英数字（ノーツ記号）の位置 */
  cols: number[];
}

function segments(lines: readonly string[], chart: ChartBlock, mi: number): Segment[] {
  const m = chart.measures[mi];
  const out: Segment[] = [];
  for (let i = m.firstItem; i <= m.lastItem; i++) {
    const it = chart.items[i];
    if (it.k !== 'notes') continue;
    const raw = lines[it.line] ?? '';
    const cols: number[] = [];
    for (let p = it.start; p < it.end; p++) if (isNoteSymbolCode(raw.charCodeAt(p))) cols.push(p);
    out.push({ line: it.line, start: it.start, end: it.end, cols });
  }
  return out;
}

/** 小節のノーツ記号を並べたもの（長さ = 文字数） */
export function readMeasureChars(lines: readonly string[], chart: ChartBlock, mi: number): string[] {
  const out: string[] = [];
  for (const s of segments(lines, chart, mi)) for (const c of s.cols) out.push(lines[s.line][c]);
  return out;
}

const leadingWs = (s: string) => /^[ \t　]*/.exec(s)![0];

/** 1つの小節を書き換える編集を作る */
export function editMeasure(lines: readonly string[], chart: ChartBlock, mi: number, req: MeasureEditRequest, opts: EditOptions): TextEdit[] {
  const m = chart.measures[mi];
  if (!m) throw new EditError('小節が見つかりません');
  if (m.hasTrailingAfterComma) throw new EditError(`この小節（${m.firstLine + 1}行目）はカンマの後ろに文字があるため、テキスト欄で直してください`);
  const segs = segments(lines, chart, mi);
  const N = segs.reduce((a, s) => a + s.cols.length, 0);
  if (N !== m.divs) throw new EditError('この小節は文字数の数え方が特殊なため、テキスト欄で直してください');
  const hasNewNotes = req.notes.some((x) => x.ch !== '0');
  if (req.notes.length === 0 && req.commands.length === 0) return [];
  for (const x of [...req.notes, ...req.commands]) {
    if (x.pos.n < 0 || x.pos.n >= x.pos.d) throw new EditError('小節の外の位置です');
  }

  // 必要な文字数
  let need = N === 0 ? 1 : N;
  for (const x of req.notes) if (x.ch !== '0' || N > 0) need = lcm(need, x.pos.d);
  for (const x of req.commands) if (x.pos.n !== 0 || N > 0) need = lcm(need, x.pos.d);
  let N2 = N;
  if (need !== N && (N > 0 || hasNewNotes || req.commands.some((c) => c.pos.n !== 0))) {
    N2 = lcm(N || 1, need);
    if (opts.width === 'fixed96') N2 = lcm(N2, 96);
  }
  const grow = N2 !== N;
  const factor = N === 0 ? 0 : N2 / N;

  const chars: string[] = new Array(N2).fill('0');
  const old = readMeasureChars(lines, chart, mi);
  for (let k = 0; k < N; k++) chars[k * factor] = old[k];
  for (const x of req.notes) {
    if (N2 === 0) continue;
    chars[x.pos.n * (N2 / x.pos.d)] = x.ch;
  }
  const cmdsAt = new Map<number, string[]>();
  for (const c of req.commands) {
    const idx = N2 === 0 ? 0 : c.pos.n * (N2 / c.pos.d);
    if (!cmdsAt.has(idx)) cmdsAt.set(idx, []);
    cmdsAt.get(idx)!.push(c.text);
  }

  // 文字数が変わらず、命令も入れない：その文字だけ書き換える（空白や並びは触らない）
  if (!grow && cmdsAt.size === 0) {
    const edits: TextEdit[] = [];
    let k = 0;
    for (const s of segs) {
      for (const c of s.cols) {
        if (lines[s.line][c] !== chars[k]) edits.push({ line: s.line, from: c, to: c + 1, insert: chars[k] });
        k++;
      }
    }
    return edits;
  }

  const cmdBlock = (idx: number) => (cmdsAt.get(idx) ?? []).join('\n');

  // 空の小節（",") にノーツ・命令を入れる
  if (segs.length === 0) {
    if (m.commaLine < 0) throw new EditError('閉じていない小節（カンマがない）には入れられません');
    const ws = leadingWs(lines[m.commaLine]);
    let text = '';
    if (cmdsAt.has(0)) text += cmdBlock(0) + '\n' + ws;
    text += buildChars(chars, 0, N2, cmdsAt, ws, opts.width === 'fixed96' && N2 >= 96 && N2 % 2 === 0);
    return [{ line: m.commaLine, from: m.commaCol, to: m.commaCol, insert: text }];
  }

  const edits: TextEdit[] = [];
  let cs = 0;
  const splitHalf = grow && opts.width === 'fixed96' && segs.length === 1 && N2 >= 96 && N2 % 2 === 0;
  for (const s of segs) {
    const c2 = s.cols.length * factor;
    const ws = leadingWs(lines[s.line]);
    let text = '';
    if (cmdsAt.has(cs)) text += cmdBlock(cs) + '\n' + ws;
    text += buildChars(chars, cs, c2, cmdsAt, ws, splitHalf);
    edits.push({ line: s.line, from: s.start, to: s.end, insert: text });
    cs += c2;
  }
  return edits;
}

/** chars[from .. from+count) を文字列にする。途中の命令は行を分けて入れる */
function buildChars(chars: string[], from: number, count: number, cmdsAt: Map<number, string[]>, ws: string, splitHalf: boolean): string {
  let text = '';
  for (let j = 0; j < count; j++) {
    const idx = from + j;
    if (j > 0 && cmdsAt.has(idx)) text += '\n' + cmdsAt.get(idx)!.join('\n') + '\n' + ws;
    else if (j > 0 && splitHalf && j === count / 2) text += '\n' + ws;
    text += chars[idx];
  }
  return text;
}

// ---------------------------------------------------------------- 命令の値の変更・削除

/** 命令の行の引数を書き換える */
export function editCommandArg(lines: readonly string[], line: number, newArg: string): TextEdit {
  const raw = lines[line];
  const tk = lexLine(raw);
  if (tk.kind !== 'command' || !tk.name) throw new EditError('命令の行ではありません');
  return { line, from: tk.codeStart, to: tk.codeEnd, insert: newArg === '' ? tk.name : `${tk.name} ${newArg}` };
}

/** 命令の行を消す。行末コメントがあれば、コメントは残す */
export function deleteCommandLine(lines: readonly string[], line: number): TextEdit {
  const raw = lines[line];
  const tk = lexLine(raw);
  if (tk.commentStart >= 0) return { line, from: 0, to: tk.commentStart, insert: leadingWs(raw) };
  // 行ごと消す（次の行の頭までを消す。最後の行なら前の改行を消す）
  if (line + 1 < lines.length) return { line, from: 0, to: raw.length + 1, insert: '' };
  if (line > 0) return { line: line - 1, from: lines[line - 1].length, to: lines[line - 1].length + 1 + raw.length, insert: '' };
  return { line, from: 0, to: raw.length, insert: '' };
}

// ---------------------------------------------------------------- BALLOON の連動

export type BalloonOp = { insertAt: number; value: number } | { removeAt: number } | { setAt: number; value: number };

/**
 * そのコースの BALLOON（または BALLOONNOR など）の値の並びを fn で書き換える。
 * コースにヘッダーが無ければ、globalValue（COURSE より前の BALLOON）を元にコースに作る。
 * 並びが変わらなければ null（書き方の空白などはそのまま）。
 */
export function editBalloonList(
  lines: readonly string[],
  section: CourseSection,
  key: string,
  fn: (values: string[]) => string[],
  globalValue?: string,
): TextEdit | null {
  const items = section.headers.filter((h) => h.key.toUpperCase() === key);
  const h: HeaderItem | undefined = items[items.length - 1];
  const src = h ? h.value : (globalValue ?? '');
  const values = src.trim() === '' ? [] : src.split(',').map((v) => v.trim());
  const next = fn([...values]);
  if (h && next.length === values.length && next.every((v, i) => v === values[i])) return null;
  if (!h && next.length === 0) return null;
  const text = next.join(',');
  if (h) {
    const raw = lines[h.line];
    const tk = lexLine(raw);
    const colon = raw.indexOf(':', tk.codeStart);
    return { line: h.line, from: colon + 1, to: tk.codeEnd, insert: text };
  }
  // ヘッダーが無い: COURSE の行の下（無ければ #START の上）に作る
  const after = section.courseLine;
  if (after >= 0) return { line: after, from: lines[after].length, to: lines[after].length, insert: `\n${key}:${text}` };
  const start = section.charts[0]?.startLine ?? section.lineStart;
  return { line: start, from: 0, to: 0, insert: `${key}:${text}\n` };
}

/** 1つだけの操作（入れる・消す・変える） */
export function editBalloonHeader(lines: readonly string[], section: CourseSection, key: string, op: BalloonOp, defaultValue = 5): TextEdit | null {
  return editBalloonList(lines, section, key, (values) => {
    const ensure = (n: number) => {
      while (values.length < n) values.push(String(defaultValue));
    };
    if ('insertAt' in op) {
      ensure(op.insertAt);
      values.splice(op.insertAt, 0, String(op.value));
    } else if ('removeAt' in op) {
      if (op.removeAt < values.length) values.splice(op.removeAt, 1);
    } else {
      ensure(op.setAt + 1);
      values[op.setAt] = String(op.value);
    }
    return values;
  });
}

/** 行と列の編集を、文章全体での位置に直す（CodeMirror に渡す形） */
export function toOffsets(lineStarts: (line: number) => number, edits: TextEdit[]): { from: number; to: number; insert: string }[] {
  return edits.map((e) => ({ from: lineStarts(e.line) + e.from, to: lineStarts(e.line) + e.to, insert: e.insert }));
}

/** 文字列に編集を当てる（テスト用） */
export function applyEditsToText(text: string, edits: TextEdit[]): string {
  const lines = text.split('\n');
  const starts: number[] = [];
  let p = 0;
  for (const l of lines) {
    starts.push(p);
    p += l.length + 1;
  }
  const offs = toOffsets((l) => starts[l], edits).sort((a, b) => b.from - a.from);
  let out = text;
  for (const o of offs) out = out.slice(0, o.from) + o.insert + out.slice(o.to);
  return out;
}

// ---------------------------------------------------------------- ヘッダーの値

/** ヘッダーの値だけを書き換える（キー・コロン・行末コメントはそのまま） */
export function editHeaderValue(lines: readonly string[], h: HeaderItem, value: string): TextEdit {
  const raw = lines[h.line];
  const tk = lexLine(raw);
  const colon = raw.indexOf(':', tk.codeStart);
  if (colon < 0) throw new EditError('ヘッダーの行ではありません');
  let from = colon + 1;
  while (from < tk.codeEnd && (raw[from] === ' ' || raw[from] === '\t')) from++;
  return { line: h.line, from, to: Math.max(from, tk.codeEnd), insert: value };
}

/** OFFSET の値を delta 秒ずらした文字列（元の小数の桁数を保つ。最低2桁） */
export function shiftOffsetValue(old: string, delta: number): string {
  const v = Number(old.trim());
  const base = Number.isFinite(v) ? v : 0;
  const decOld = (/\.(\d+)/.exec(old.trim())?.[1].length ?? 0);
  const decDelta = (/\.(\d+)/.exec(String(delta))?.[1].length ?? 0);
  const dec = Math.min(6, Math.max(2, decOld, decDelta));
  let s = (Math.round((base + delta) * 10 ** dec) / 10 ** dec).toFixed(dec);
  if (s === `-${(0).toFixed(dec)}`) s = (0).toFixed(dec);
  return s;
}
