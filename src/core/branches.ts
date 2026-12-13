/**
 * 譜面分岐（#BRANCHSTART 〜 #BRANCHEND）の構造を読む・作る。
 *
 * - branchBlocks: 譜面ブロックの中の分岐の区間を、書かれた行から読み取る（文字は変えない）。
 *   普通(#N)・玄人(#E)・達人(#M) それぞれの小節の数を数え、ずれの確認に使う。
 * - makeBranchEdits: 選んだ小節を「3つの分岐に同じ中身をコピーした区間」に書き換える。
 *
 * 区間の決まり（OpenTaiko 0.7 の CTja.cs と同じ読み方）:
 * - #BRANCHSTART で区間が始まり、次の #BRANCHSTART・#BRANCHEND・#END で終わる。
 * - #N / #E / #M の後ろの小節が、その分岐の小節になる。
 */
import type { ChartBlock, MeasureInfo } from './parser';
import type { TextEdit } from './edit';

export interface BranchBlock {
  /** #BRANCHSTART の行 */
  startLine: number;
  /** #BRANCHSTART の引数（'p,80,90' など） */
  arg: string;
  /** 区間を閉じた #BRANCHEND の行（なければ -1：次の #BRANCHSTART か #END で終わる） */
  endLine: number;
  /** 区間の最後の行（#BRANCHEND、または次の区間・#END の手前） */
  lastLine: number;
  /** 区間の中身の最後の行（#BRANCHEND、なければ最後の小節・#N/#E/#M の行。後ろのコメントや空行は含まない） */
  bodyEndLine: number;
  /** #N #E #M の行（なければ -1） */
  markerLine: [number, number, number];
  /** 分岐ごとの小節（MeasureInfo.index の並び） */
  measures: [number[], number[], number[]];
  /** #N #E #M のどれにも入っていない小節（#BRANCHSTART の直後など） */
  looseMeasures: number[];
}

const MARK: Record<string, number> = { '#N': 0, '#E': 1, '#M': 2 };

/** 譜面ブロックの中の分岐の区間を読む */
export function branchBlocks(chart: ChartBlock): BranchBlock[] {
  const out: BranchBlock[] = [];
  let cur: BranchBlock | null = null;
  let branch = -1;
  const close = (lastLine: number) => {
    if (cur) {
      cur.lastLine = lastLine;
      out.push(cur);
    }
    cur = null;
    branch = -1;
  };
  // 小節の終わり（カンマ）の item 番号 → 小節
  const measureEndAt = new Map<number, number>();
  for (const m of chart.measures) measureEndAt.set(m.lastItem, m.index);
  const items = chart.items;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.k === 'cmd') {
      if (it.name === '#BRANCHSTART') {
        close(it.line - 1);
        cur = {
          startLine: it.line,
          arg: it.arg,
          endLine: -1,
          lastLine: it.line,
          bodyEndLine: it.line,
          markerLine: [-1, -1, -1],
          measures: [[], [], []],
          looseMeasures: [],
        };
      } else if (it.name === '#BRANCHEND') {
        if (cur) {
          (cur as BranchBlock).endLine = it.line;
          (cur as BranchBlock).bodyEndLine = it.line;
          close(it.line);
        }
      } else if (it.name in MARK && cur) {
        branch = MARK[it.name];
        const c = cur as BranchBlock;
        if (c.markerLine[branch] < 0) c.markerLine[branch] = it.line;
        c.bodyEndLine = Math.max(c.bodyEndLine, it.line);
      }
    }
    const mi = measureEndAt.get(i);
    if (mi !== undefined && cur) {
      const c = cur as BranchBlock;
      // 小節の中身が無い（#BRANCHEND だけの「小節」）は数えない
      const m = chart.measures[mi];
      const hasBody = items.slice(m.firstItem, m.lastItem + 1).some((x) => x.k === 'notes' || x.k === 'comma');
      c.bodyEndLine = Math.max(c.bodyEndLine, m.lastLine);
      if (hasBody) {
        if (branch >= 0) c.measures[branch].push(mi);
        else c.looseMeasures.push(mi);
      }
    }
  }
  close(chart.endLine >= 0 ? chart.endLine - 1 : (items.at(-1)?.line ?? chart.startLine));
  return out;
}

const STRUCT = new Set(['#BRANCHSTART', '#BRANCHEND', '#N', '#E', '#M']);

/**
 * 小節の頭にある、分岐の形を決める命令（#BRANCHSTART・#N・#E・#M・#BRANCHEND）。
 * 命令はその後ろの小節に含まれるので、分岐の最初の小節や、分岐のすぐ後の小節の頭にはこれらが入っている。
 */
export function leadingStructure(chart: ChartBlock, m: MeasureInfo): { line: number; name: string }[] {
  const out: { line: number; name: string }[] = [];
  for (let i = m.firstItem; i <= m.lastItem && i >= 0; i++) {
    const it = chart.items[i];
    if (!it || it.k === 'notes' || it.k === 'comma') break;
    if (it.k === 'cmd' && STRUCT.has(it.name)) out.push({ line: it.line, name: it.name });
  }
  return out;
}

/** 分岐の形を決める命令を除いた、小節の最初の行 */
export function measureStartLine(chart: ChartBlock, m: MeasureInfo): number {
  const lead = leadingStructure(chart, m);
  return lead.length ? lead[lead.length - 1].line + 1 : m.firstLine;
}

/** 小節の中身（ノーツかカンマ）がある最初の行 */
export function contentLine(chart: ChartBlock, m: MeasureInfo): number {
  for (let i = m.firstItem; i <= m.lastItem && i >= 0; i++) {
    const it = chart.items[i];
    if (it && (it.k === 'notes' || it.k === 'comma')) return it.line;
  }
  return m.lastLine;
}

/** 行が分岐の区間（#BRANCHSTART〜最後の行）の中か */
export function blockAtLine(blocks: readonly BranchBlock[], line: number): BranchBlock | null {
  return blocks.find((b) => line >= b.startLine && line <= b.lastLine) ?? null;
}

export class BranchEditError extends Error {}

/**
 * 小節 a〜b（MeasureInfo.index、両端を含む）を分岐にする。
 * 3つの分岐（#N #E #M）に、いまの中身（命令・コメントも）をそのままコピーする。
 * cond は #BRANCHSTART の引数（例 'p,80,90'）。
 */
export function makeBranchEdits(lines: readonly string[], chart: ChartBlock, a: number, b: number, cond: string): TextEdit[] {
  if (a > b) [a, b] = [b, a];
  const ma = chart.measures[a];
  const mb = chart.measures[b];
  if (!ma || !mb) throw new BranchEditError('小節が見つかりません');
  if (mb.commaLine < 0) throw new BranchEditError('カンマで閉じていない小節は分岐にできません');
  const blocks = branchBlocks(chart);
  const start = measureStartLine(chart, ma);
  for (const bl of blocks) {
    if (start <= bl.lastLine && mb.lastLine >= bl.startLine) {
      throw new BranchEditError('もう分岐になっている小節が入っています（分岐の中に分岐は作れません）');
    }
  }
  // 最後の小節の行に、次の小節の命令などが同じ行で続いていないこと（カンマの後ろに文字がある行は分けない）
  const last = lines[mb.lastLine] ?? '';
  const cr = last.endsWith('\r') ? '\r' : '';
  const strip = (s: string) => (s.endsWith('\r') ? s.slice(0, -1) : s);
  const body: string[] = [];
  for (let i = start; i <= mb.lastLine; i++) body.push(strip(lines[i]));
  const eol = cr ? '\r\n' : '\n';
  const c = cond.trim() || 'p,80,90';
  const head = `#BRANCHSTART ${c}${eol}#N${eol}`;
  const tail = ['#E', ...body, '#M', ...body, '#BRANCHEND'].map((s) => '\n' + s + cr).join('');
  const lastLen = (lines[mb.lastLine] ?? '').length;
  return [
    { line: start, from: 0, to: 0, insert: head },
    { line: mb.lastLine, from: lastLen, to: lastLen, insert: tail },
  ];
}

/**
 * 分岐をやめる：表示中の分岐 keep（0〜2）の中身だけを残し、#BRANCHSTART〜#BRANCHEND と他の分岐を消す。
 * 区間の外のコメントや空行はそのまま。
 */
export function removeBranchEdits(lines: readonly string[], block: BranchBlock, keep: number): TextEdit[] {
  const from = block.markerLine[keep];
  if (from < 0) throw new BranchEditError('この分岐（#N/#E/#M）が書かれていません');
  // keep の分岐の中身 = マーカーの次の行から、次のマーカー（または区間の終わり）の手前まで
  const others = block.markerLine.filter((l) => l > from);
  const endMark = block.endLine >= 0 ? block.endLine : block.bodyEndLine + 1;
  const to = others.length ? Math.min(...others) : endMark;
  const keepLines: string[] = [];
  for (let i = from + 1; i < to; i++) keepLines.push(lines[i]);
  // 区間全体（#BRANCHSTART 〜 #BRANCHEND、なければ最後の行）を keepLines に置き換える
  const lastIncl = block.bodyEndLine;
  const edits: TextEdit[] = [];
  // 1行の書き換えしかできないので、最初の行を「中身」に、残りの行を消す
  const first = block.startLine;
  const lastText = lines[lastIncl] ?? '';
  // first 行の頭から lastIncl 行の終わりまでを、ひとつの TextEdit で置き換える
  // （TextEdit は line の from から to まで。to を行の長さより大きくすると次の行に入るので、合計の長さを使う）
  let span = 0;
  for (let i = first; i < lastIncl; i++) span += lines[i].length + 1;
  span += lastText.length;
  const cr = lastText.endsWith('\r') ? '\r' : '';
  const strip = (s: string) => (s.endsWith('\r') ? s.slice(0, -1) : s);
  const insert = keepLines.map(strip).join(cr ? '\r\n' : '\n') + (keepLines.length ? cr : '');
  edits.push({ line: first, from: 0, to: span, insert });
  return edits;
}
