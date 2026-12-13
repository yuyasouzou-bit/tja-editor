/**
 * 譜面チェック：書き間違いや気をつけたほうがいいところを一覧にする。
 *
 * 集めるもの:
 * - 読み込み（parser.ts）と時刻計算（timing.ts）が出した注意（連打の終端忘れ、BALLOON の不足など）
 * - 分岐：#N #E #M の小節の数・長さのずれ、書かれていない分岐、条件の書き方
 * - 小節の文字数：1小節を何行かに分けたときの行ごとの文字数の不揃い、区切りに合わない文字数
 * - BALLOON の値が風船の数より多い
 *
 * 文章は書き換えない（見るだけ）。
 */
import { isNoteSymbolCode } from '../core/lexer';
import { courseHeaderValue, DIFFICULTY_LABELS_JA, type ChartBlock, type CourseSection, type ParsedTja, type Severity } from '../core/parser';
import { branchBlocks, type BranchBlock } from '../core/branches';
import { BRANCH_NAMES, type TimedChart } from '../core/timing';
import { isBalloonLike } from '../core/notes';

export interface CheckItem {
  severity: Severity;
  message: string;
  /** 行番号（0始まり）。-1 = 行を指せない */
  line: number;
  /** コース（parsed.sections の番号）。-1 = ファイル全体 */
  section: number;
  chart: number;
  /** 分岐の中の行なら、その分岐（0〜2）。それ以外は -1 */
  branch: number;
}

export const SEVERITY_LABEL: Record<Severity, string> = { error: 'エラー', warning: '注意', info: 'メモ' };
const ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** コースの名前（「おに」「おに 2P」など） */
export function courseName(p: ParsedTja, section: number, chart: number): string {
  if (section < 0) return '全体';
  const s = p.sections[section];
  if (!s) return '';
  const base = DIFFICULTY_LABELS_JA[s.difficulty] ?? s.courseValue;
  return s.charts.length > 1 ? `${base} ${chart + 1}P` : base;
}

/** 1つの譜面ブロックをチェックする */
export function checkChart(p: ParsedTja, si: number, ci: number, t: TimedChart | null): CheckItem[] {
  const sec = p.sections[si];
  const chart = sec?.charts[ci];
  if (!sec || !chart) return [];
  const out: CheckItem[] = [];
  const blocks = branchBlocks(chart);
  const push = (severity: Severity, line: number, message: string) => {
    out.push({ severity, line, message, section: si, chart: ci, branch: branchOfLine(blocks, line) });
  };

  if (t) for (const d of t.diagnostics) push(d.severity, d.line, d.message);
  checkBranches(chart, blocks, t, push);
  checkMeasureWidths(p, chart, t, push);
  if (t) checkBalloonCount(p, sec, t, push);
  return out;
}

/**
 * ファイル全体をチェックする。
 * timingFor は (コース, 譜面ブロック) の時刻計算（無ければ null）を返す。
 */
export function checkDocument(p: ParsedTja, timingFor: (si: number, ci: number) => TimedChart | null): CheckItem[] {
  const out: CheckItem[] = [];
  // 読み込みの注意（コースに割り当てる）
  for (const d of p.diagnostics) {
    let si = -1;
    let ci = 0;
    p.sections.forEach((s, i) => {
      if (d.line >= s.lineStart && d.line <= s.lineEnd) {
        si = i;
        s.charts.forEach((c, j) => {
          if (d.line >= c.startLine && (c.endLine < 0 || d.line <= c.endLine)) ci = j;
        });
      }
    });
    out.push({ severity: d.severity, line: d.line, message: d.message, section: si, chart: ci, branch: -1 });
  }
  p.sections.forEach((s, si) => {
    s.charts.forEach((_, ci) => out.push(...checkChart(p, si, ci, timingFor(si, ci))));
  });
  return sortItems(dedupe(out));
}

export function sortItems(items: CheckItem[]): CheckItem[] {
  return items.sort((a, b) => a.section - b.section || a.chart - b.chart || ORDER[a.severity] - ORDER[b.severity] || a.line - b.line);
}

function dedupe(items: CheckItem[]): CheckItem[] {
  const seen = new Set<string>();
  return items.filter((x) => {
    const k = `${x.section}/${x.chart}/${x.line}/${x.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function branchOfLine(blocks: readonly BranchBlock[], line: number): number {
  for (const b of blocks) {
    if (line < b.startLine || line > b.lastLine) continue;
    let br = -1;
    let at = -1;
    b.markerLine.forEach((ml, i) => {
      if (ml >= 0 && ml <= line && ml > at) {
        at = ml;
        br = i;
      }
    });
    return br;
  }
  return -1;
}

type Push = (severity: Severity, line: number, message: string) => void;

// ---------------------------------------------------------------- 分岐

function checkBranches(chart: ChartBlock, blocks: BranchBlock[], t: TimedChart | null, push: Push) {
  // 分岐の外にある #N #E #M #BRANCHEND
  for (const it of chart.items) {
    if (it.k !== 'cmd') continue;
    if (it.name === '#N' || it.name === '#E' || it.name === '#M' || it.name === '#BRANCHEND') {
      const inBlock = blocks.some((b) => it.line > b.startLine && it.line <= b.lastLine);
      if (!inBlock) push('warning', it.line, `${it.name} が #BRANCHSTART の外にあります（無視されます）`);
    }
  }
  for (const b of blocks) {
    // 条件の書き方: 種類,玄人の条件,達人の条件
    const parts = b.arg.split(',').map((s) => s.trim());
    const kind = (parts[0] ?? '').toLowerCase();
    if (parts.length < 3 || !['p', 'r', 's', 'd', 'h'].includes(kind) || !isFinite(Number(parts[1])) || !isFinite(Number(parts[2])) || parts[1] === '' || parts[2] === '') {
      push('warning', b.startLine, `#BRANCHSTART の条件「${b.arg}」が読めません（例: p,80,90 = 精度80%で玄人、90%で達人）`);
    }
    const present = b.markerLine.map((l) => l >= 0);
    if (!present.some(Boolean)) {
      push('warning', b.startLine, '#BRANCHSTART の後に #N・#E・#M がありません（分岐の中身がありません）');
      continue;
    }
    if (b.looseMeasures.length) {
      push('warning', b.startLine, `#BRANCHSTART と最初の #N・#E・#M の間に小節が ${b.looseMeasures.length} 個あります（どの分岐にも入りません）`);
    }
    const missing = [0, 1, 2].filter((i) => !present[i]);
    if (missing.length) {
      push('warning', b.startLine, `この分岐には${missing.map((i) => `${BRANCH_NAMES[i]}（${['#N', '#E', '#M'][i]}）`).join('・')}が書かれていません`);
    }
    const counts = b.measures.map((m) => m.length);
    const shown = [0, 1, 2].filter((i) => present[i]);
    if (shown.length >= 2 && new Set(shown.map((i) => counts[i])).size > 1) {
      push('warning', b.startLine, `分岐ごとの小節の数がそろっていません（${shown.map((i) => `${BRANCH_NAMES[i]} ${counts[i]}`).join('、')}）`);
    } else if (t && shown.length >= 2) {
      // 小節の数は同じでも、拍子や BPM の違いで長さがずれていないか
      const len = shown.map((i) => branchLength(t, b.measures[i]));
      const lo = Math.min(...len);
      const hi = Math.max(...len);
      if (hi - lo >= 1) {
        push('warning', b.startLine, `分岐ごとの長さが ${fmtMs(hi - lo)} ずれています（${shown.map((i, k) => `${BRANCH_NAMES[i]} ${fmtMs(len[k])}`).join('、')}）。分岐の後のノーツの時刻がずれます`);
      }
    }
  }
}

function branchLength(t: TimedChart, measureIdx: number[]): number {
  const set = new Set(measureIdx);
  let sum = 0;
  for (const m of t.measures) if (set.has(m.textMeasure)) sum += m.endTime - m.startTime;
  return sum;
}

const fmtMs = (ms: number) => (ms >= 1000 ? `${(Math.round(ms / 10) / 100).toFixed(2)}秒` : `${Math.round(ms)}ms`);

// ---------------------------------------------------------------- 小節の文字数

/** 4分・8分・12分・16分・24分…（768 の約数）のどれかに合う細かさか */
function isNiceGrid(divs: number, sigNum: number, sigDen: number): boolean {
  if (divs <= 0) return true;
  const g = (divs * sigDen) / sigNum;
  const r = Math.round(g);
  if (Math.abs(g - r) > 1e-6 || r <= 0) return false;
  return 768 % r === 0 || r % 768 === 0;
}

function checkMeasureWidths(p: ParsedTja, chart: ChartBlock, t: TimedChart | null, push: Push) {
  const sig = new Map<number, [number, number]>();
  if (t) for (const m of t.measures) if (!sig.has(m.textMeasure)) sig.set(m.textMeasure, [m.sigNum || 4, m.sigDen || 4]);
  for (const m of chart.measures) {
    if (m.divs <= 0) continue;
    const [num, den] = sig.get(m.index) ?? [4, 4];
    if (isNiceGrid(m.divs, num, den)) continue;
    // 1小節を何行かに分けて書いているとき、行ごとの文字数
    const items = chart.items.slice(m.firstItem, m.lastItem + 1);
    const noteItems = items.filter((x) => x.k === 'notes');
    const firstN = items.findIndex((x) => x.k === 'notes');
    let lastN = -1;
    items.forEach((x, i) => {
      if (x.k === 'notes') lastN = i;
    });
    const cmdBetween = firstN >= 0 && items.slice(firstN, lastN + 1).some((x) => x.k === 'cmd');
    const counts = noteItems.map((x) => {
      if (x.k !== 'notes') return 0;
      const raw = p.lines[x.line];
      let n = 0;
      for (let i = x.start; i < x.end; i++) if (isNoteSymbolCode(raw.charCodeAt(i))) n++;
      return n;
    });
    const sigText = num === 4 && den === 4 ? '' : `（拍子 ${num}/${den}）`;
    if (counts.length >= 2 && !cmdBetween && new Set(counts).size > 1) {
      push('warning', m.firstLine, `行ごとの文字数がそろっていません（${counts.join('・')} 文字、合計 ${m.divs} 文字）${sigText}。書き間違いかもしれません`);
    } else {
      push('info', m.firstLine, `${m.divs} 文字の小節です${sigText}。4分・8分・16分などの区切りに合わない数です（5連符などのつもりなら問題ありません）`);
    }
  }
}

// ---------------------------------------------------------------- BALLOON

function balloonListLength(p: ParsedTja, sec: CourseSection, key: string): number | null {
  const v = courseHeaderValue(p, sec, key);
  if (v === undefined) return null;
  let n = 0;
  for (const s of v.split(',')) {
    if (s.trim() === '') break;
    n++;
  }
  return n;
}

function checkBalloonCount(p: ParsedTja, sec: CourseSection, t: TimedChart, push: Push) {
  const keys = t.hasBranches ? ['BALLOONNOR', 'BALLOONEXP', 'BALLOONMAS'] : ['BALLOON'];
  keys.forEach((key, b) => {
    const len = balloonListLength(p, sec, key);
    if (len === null) return;
    const mask = 1 << b;
    let used = 0;
    for (const n of t.notes) if (n.branches & mask && isBalloonLike(n.kind) && n.balloonIndex >= 0) used = Math.max(used, n.balloonIndex + 1);
    if (len > used) {
      const h = [...sec.headers].reverse().find((x) => x.key === key);
      push('info', h?.line ?? sec.courseLine, `${key} の値が ${len} 個ありますが、風船は ${used} 個です（後ろの ${len - used} 個は使われません）`);
    }
  });
}
