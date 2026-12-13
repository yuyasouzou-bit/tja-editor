/**
 * 小節をまとめて書き換える操作（第2段階）。
 *
 * - 細かさの変換：小節の文字数を2倍（各文字の後ろに 0）や半分（1つおきの 0 を消す）にする。
 *   ノーツの時刻は変わらない。行の分け方・命令・コメントはそのまま。
 * - くり返し配置：選んだ小節を、命令やコメントごと後ろに写す。
 *
 * どちらも tja の文字の書き換え（TextEdit）だけを返す。
 */
import type { ChartBlock, MeasureInfo } from './parser';
import type { TextEdit } from './edit';
import { isNoteSymbolCode } from './lexer';
import { branchBlocks, contentLine, leadingStructure } from './branches';

export class MeasureOpError extends Error {}

/** 小節の中のノーツ文字（行と位置） */
function noteItems(chart: ChartBlock, m: MeasureInfo) {
  const out: { line: number; start: number; end: number }[] = [];
  for (let i = m.firstItem; i <= m.lastItem; i++) {
    const it = chart.items[i];
    if (it?.k === 'notes') out.push(it);
  }
  return out;
}

/**
 * 小節の細かさを変える。factor 2 = 2倍に細かく、0.5 = 半分に粗く。
 * measureIdx は chart.measures の番号（tja に書かれた順）。
 */
export function resampleEdits(lines: readonly string[], chart: ChartBlock, measureIdx: readonly number[], factor: 2 | 0.5): TextEdit[] {
  const edits: TextEdit[] = [];
  let changed = 0;
  for (const mi of [...new Set(measureIdx)].sort((a, b) => a - b)) {
    const m = chart.measures[mi];
    if (!m) continue;
    if (m.hasTrailingAfterComma) throw new MeasureOpError(`${mi + 1}番目の小節はカンマの後ろに文字があるので変えられません。テキスト欄で直してください`);
    if (m.divs === 0) continue;
    if (factor === 0.5 && m.divs % 2 !== 0) throw new MeasureOpError(`${m.divs} 文字の小節があるので、半分にできません`);
    let pos = 0;
    const mEdits: TextEdit[] = [];
    for (const it of noteItems(chart, m)) {
      const s = lines[it.line].slice(it.start, it.end);
      let out = '';
      for (let k = 0; k < s.length; k++) {
        const c = s[k];
        if (!isNoteSymbolCode(s.charCodeAt(k))) {
          out += c;
          continue;
        }
        if (factor === 2) out += c + '0';
        else {
          if (pos % 2 === 1) {
            if (c !== '0') throw new MeasureOpError('半分にすると消えてしまうノーツがあります（1つおきの位置がすべて 0 の小節だけ半分にできます）');
          } else out += c;
        }
        pos++;
      }
      if (out !== s) mEdits.push({ line: it.line, from: it.start, to: it.end, insert: out });
    }
    if (mEdits.length) changed++;
    edits.push(...mEdits);
  }
  if (changed === 0 && edits.length === 0) throw new MeasureOpError('変えられるノーツの小節がありません');
  return edits;
}

const isCommentOnly = (s: string) => /^\s*\/\//.test(s);

/**
 * 小節 a〜b（chart.measures の番号、書かれた順で続いていること）を、命令やコメントごと times 回うしろに写す。
 * 小節のすぐ上にあるコメントだけの行（「// サビ」など）も一緒に写す。
 */
export function repeatEdits(lines: readonly string[], chart: ChartBlock, a: number, b: number, times: number): TextEdit[] {
  if (a > b) [a, b] = [b, a];
  const ma = chart.measures[a];
  const mb = chart.measures[b];
  if (!ma || !mb) throw new MeasureOpError('小節が見つかりません');
  if (!Number.isInteger(times) || times < 1 || times > 64) throw new MeasureOpError('くり返す回数は 1〜64 にしてください');
  if (mb.commaLine < 0) throw new MeasureOpError('カンマで閉じていない小節はくり返せません');
  for (let i = a; i <= b; i++) {
    if (chart.measures[i].hasTrailingAfterComma) throw new MeasureOpError('カンマの後ろに文字がある小節はくり返せません。テキスト欄で直してください');
  }
  const prev = chart.measures[a - 1];
  const next = chart.measures[b + 1];
  if ((prev && prev.lastLine >= ma.firstLine) || (next && next.firstLine <= mb.lastLine)) {
    throw new MeasureOpError('ほかの小節と同じ行に書かれている小節はくり返せません。テキスト欄で行を分けてください');
  }
  // 分岐の途中で切れる範囲はだめ（分岐の中だけ、または分岐をまるごと含むのはよい）
  const c0 = contentLine(chart, ma);
  const c1 = mb.lastLine;
  let endLine = mb.lastLine;
  const blocks = branchBlocks(chart);
  const wholeBlocks = new Set<number>();
  for (const bl of blocks) {
    const inside = (line: number) => line > bl.startLine && line <= bl.lastLine;
    // #BRANCHSTART からその分岐の終わりまで入っていれば、分岐ごと写す
    const all = [...bl.measures.flat(), ...bl.looseMeasures];
    const blockLast = all.length ? Math.max(...all) : -1;
    if (ma.firstLine <= bl.startLine && blockLast <= b && (blockLast >= a || bl.startLine <= c1)) {
      wholeBlocks.add(bl.startLine);
      // #BRANCHEND は次の小節の頭に書かれているので、それも写して、その後ろに入れる
      if (bl.endLine > endLine) endLine = bl.endLine;
      continue;
    }
    if (c1 < bl.startLine || c0 > bl.lastLine) continue;
    const s = inside(c0);
    const e = inside(c1);
    if (s !== e || (!s && !e)) throw new MeasureOpError('分岐（#BRANCHSTART〜#BRANCHEND）の途中で切れる範囲はくり返せません');
    const which = (line: number) => {
      let w = -1;
      bl.markerLine.forEach((ml, k) => {
        if (ml >= 0 && ml < line && (w < 0 || ml > bl.markerLine[w])) w = k;
      });
      return w;
    };
    if (which(c0) !== which(c1)) throw new MeasureOpError('普通・玄人・達人の境目をまたぐ範囲はくり返せません');
  }
  // 写しはじめの行：頭にある分岐の命令は、まるごと写す分岐の #BRANCHSTART 以外は写さない
  let first = ma.firstLine;
  const lead = leadingStructure(chart, ma);
  if (lead.length) {
    const keep = lead.findIndex((x) => x.name === '#BRANCHSTART' && wholeBlocks.has(x.line));
    first = keep >= 0 ? lead[keep].line : lead[lead.length - 1].line + 1;
  } else {
    const floor = prev ? prev.lastLine + 1 : chart.startLine + 1;
    while (first - 1 >= floor && isCommentOnly(lines[first - 1])) first--;
  }

  const strip = (s: string) => (s.endsWith('\r') ? s.slice(0, -1) : s);
  const last = lines[endLine] ?? '';
  const cr = last.endsWith('\r') ? '\r' : '';
  const body: string[] = [];
  for (let i = first; i <= endLine; i++) body.push(strip(lines[i]));
  let insert = '';
  for (let k = 0; k < times; k++) for (const s of body) insert += '\n' + s + cr;
  return [{ line: endLine, from: last.length, to: last.length, insert }];
}
