/**
 * 2つの版の tja を行ごとに比べる（Myers の方法）。
 * 変わった所をまとまり（ハンク）にし、それぞれがどのコース・どの小節かを付ける。
 */
import type { ParsedTja } from './parser';
import { blockAtLine, branchBlocks } from './branches';

export type DiffOp = { kind: 'same' | 'del' | 'add'; a: number; b: number };

/**
 * a と b の行の違い。返す並びは a・b の頭から順。
 * 'del' は a の a 行目だけ、'add' は b の b 行目だけ、'same' は両方にある行。
 */
export function diffLines(a: readonly string[], b: readonly string[]): DiffOp[] {
  // 頭と終わりの同じ所は先に除く（速くするため）
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const mid = myers(A, B).map((o) => ({ kind: o.kind, a: o.a + pre, b: o.b + pre }));
  const out: DiffOp[] = [];
  for (let i = 0; i < pre; i++) out.push({ kind: 'same', a: i, b: i });
  out.push(...mid);
  for (let i = 0; i < suf; i++) out.push({ kind: 'same', a: a.length - suf + i, b: b.length - suf + i });
  return out;
}

/** 違いがこれより多いときは、細かく比べるのをやめて「まるごと入れ替え」とする（メモリを使いすぎないため） */
const MAX_EDITS = 2000;

function myers(a: readonly string[], b: readonly string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  const whole = (): DiffOp[] => [...a.map((_, i) => ({ kind: 'del' as const, a: i, b: 0 })), ...b.map((_, j) => ({ kind: 'add' as const, a: n, b: j }))];
  if (n === 0 || m === 0) return whole();
  const max = Math.min(n + m, MAX_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 4);
  /** trace[d] = d 回目を調べる前の v の、k = −d−1 〜 d+1 の部分（添え字は k + d + 1） */
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return whole();
  const ops: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const t = trace[d];
    const at = (k: number) => t[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      ops.push({ kind: 'same', a: x, b: y });
    }
    if (x === prevX) {
      y--;
      ops.push({ kind: 'add', a: x, b: y });
    } else {
      x--;
      ops.push({ kind: 'del', a: x, b: y });
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    ops.push({ kind: 'same', a: x, b: y });
  }
  return ops.reverse();
}

export interface DiffHunk {
  /** 比べる元（a）の行の範囲 [aStart, aEnd) */
  aStart: number;
  aEnd: number;
  /** 今の版（b）の行の範囲 [bStart, bEnd) */
  bStart: number;
  bEnd: number;
  /** 前後の同じ行も含めた中身 */
  lines: { kind: 'same' | 'del' | 'add'; text: string; a: number; b: number }[];
}

/** 変わった所を、前後 context 行ずつ付けてまとめる */
export function diffHunks(a: readonly string[], b: readonly string[], context = 2): DiffHunk[] {
  const ops = diffLines(a, b);
  const hunks: DiffHunk[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].kind === 'same') {
      i++;
      continue;
    }
    // 変わった所の始まり。後ろへ、同じ行が context×2 より長く続くまで伸ばす
    let end = i;
    let j = i;
    while (j < ops.length) {
      if (ops[j].kind !== 'same') {
        end = j;
        j++;
        continue;
      }
      let k = j;
      while (k < ops.length && ops[k].kind === 'same') k++;
      if (k >= ops.length || k - j > context * 2) break;
      j = k;
    }
    const from = Math.max(0, i - context);
    const to = Math.min(ops.length, end + 1 + context);
    const slice = ops.slice(from, to);
    const changed = slice.filter((o) => o.kind !== 'same');
    const firstA = changed.find((o) => o.kind === 'del')?.a ?? changed[0].a;
    const firstB = changed.find((o) => o.kind === 'add')?.b ?? changed[0].b;
    hunks.push({
      aStart: firstA,
      aEnd: Math.max(firstA, ...changed.filter((o) => o.kind === 'del').map((o) => o.a + 1)),
      bStart: firstB,
      bEnd: Math.max(firstB, ...changed.filter((o) => o.kind === 'add').map((o) => o.b + 1)),
      lines: slice.map((o) => ({ kind: o.kind, text: o.kind === 'del' ? a[o.a] : b[o.b], a: o.a, b: o.b })),
    });
    i = end + 1;
  }
  return hunks;
}

export interface LineLocation {
  /** コース（sections の番号）。-1 = コースの外（ファイルの頭のヘッダーなど） */
  section: number;
  chart: number;
  /** 書かれた順の小節番号（1始まり）。0 = 小節の外 */
  measure: number;
  /** 分岐の中なら 0〜2、それ以外は -1 */
  branch: number;
}

/** その行がどのコース・どの小節・どの分岐か */
export function locateLine(p: ParsedTja, line: number): LineLocation {
  const si = p.sections.findIndex((s) => line >= s.lineStart && line <= s.lineEnd);
  if (si < 0) return { section: -1, chart: 0, measure: 0, branch: -1 };
  const sec = p.sections[si];
  let ci = sec.charts.findIndex((c) => c.startLine >= 0 && line >= c.startLine && (c.endLine < 0 || line <= c.endLine));
  if (ci < 0) return { section: si, chart: 0, measure: 0, branch: -1 };
  const chart = sec.charts[ci];
  let measure = 0;
  for (const m of chart.measures) {
    if (m.firstLine <= line) measure = m.index + 1;
    else break;
  }
  // 小節の最後の行より後ろ（#END の直前のコメントなど）は、その小節のまま
  let branch = -1;
  const bl = blockAtLine(branchBlocks(chart), line);
  if (bl) {
    for (let k = 0; k < 3; k++) if (bl.markerLine[k] >= 0 && bl.markerLine[k] <= line) branch = branch < 0 || bl.markerLine[k] >= bl.markerLine[branch] ? k : branch;
  }
  if (ci < 0) ci = 0;
  return { section: si, chart: ci, measure, branch };
}

/**
 * その変更のまとまりだけを元（a）の版に戻すための書き換え（bText の中の文字の位置）。
 * aLines は比べる相手の行（行末の CR を除いたもの）。
 */
export function revertChange(bText: string, aLines: readonly string[], h: DiffHunk): { from: number; to: number; insert: string } {
  const starts: number[] = [0];
  for (let i = 0; i < bText.length; i++) if (bText.charCodeAt(i) === 10) starts.push(i + 1);
  const nLines = starts.length;
  const lineEnd = (i: number) => (i + 1 < nLines ? starts[i + 1] - 1 : bText.length);
  const ins = aLines.slice(h.aStart, h.aEnd);
  if (h.bEnd > h.bStart) {
    let from = starts[h.bStart];
    let to = lineEnd(h.bEnd - 1);
    if (ins.length === 0) {
      // 行ごと消す（改行も1つ消す）
      if (h.bEnd < nLines) to = starts[h.bEnd];
      else if (h.bStart > 0) from = lineEnd(h.bStart - 1);
    }
    return { from, to, insert: ins.join('\n') };
  }
  if (h.bStart < nLines) return { from: starts[h.bStart], to: starts[h.bStart], insert: ins.join('\n') + '\n' };
  return { from: bText.length, to: bText.length, insert: '\n' + ins.join('\n') };
}
